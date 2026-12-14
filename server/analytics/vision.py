"""
Greenhouse IIMS - image-based crop monitoring and disease detection (Python 3.7).

Runs locally with OpenCV and ONNX Runtime from analytics/pylib (no network, no GPU):

  python vision.py ping
      Versions of numpy / OpenCV / ONNX Runtime (JSON).
  python vision.py synth  --photos DIR --out DIR [--n 80] [--seed 1]
      Synthetic labelled training images: crops of the crop photos as backgrounds, the photo's clearly green pixels
      (HSV hue/saturation and excess green) plus drawn leaves (shaded ellipses with veins), with painted symptoms - chlorosis (yellowing), necrotic spots and
      powdery mildew patches - and the per-pixel class mask. These are SYNTHETIC: they bootstrap the model until
      real photos are labelled in the app.
  python vision.py train  --data DIR --out MODEL.onnx [--epochs 12] [--seed 1]
      DIR holds NAME.png and NAME_mask.png pairs (mask = class index per pixel). Trains a small per-pixel CNN in
      numpy (the 6 channels and their 15x15 mean (AveragePool), 3x3 conv 12->32, ReLU, 1x1 conv 32->32, ReLU, 1x1 conv 32->5, softmax), holding out every 5th image,
      exports it to ONNX (hand-written protobuf, opset 13) and checks that ONNX Runtime reproduces the numpy output.
  python vision.py infer  --model MODEL.onnx --image FILE [--overlay OUT.png]
      Canopy cover, share of the canopy per symptom class, lesion count (connected components) and an overlay.

Input of the model: 6 channels per pixel - RGB / 255 and OpenCV HSV (H / 180, S / 255, V / 255).
Classes: 0 background, 1 healthy leaf, 2 chlorosis, 3 necrosis, 4 powdery mildew.
"""
import json
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'pylib'))
# Desktop installs ship without pylib: GHN_PYLIB may point at a folder with numpy / OpenCV / ONNX Runtime for Python 3.7
if os.environ.get('GHN_PYLIB'):
    sys.path.insert(0, os.environ['GHN_PYLIB'])

import numpy as np  # noqa: E402
import cv2  # noqa: E402

CLASSES = ['background', 'healthy', 'chlorosis', 'necrosis', 'powdery']
COLORS = {0: (0, 0, 0), 1: (60, 170, 60), 2: (40, 220, 240), 3: (30, 60, 140), 4: (240, 240, 240)}  # BGR overlay
MAX_SIDE = 512


def arg(name, default=None):
    a = sys.argv
    return a[a.index(name) + 1] if name in a and a.index(name) + 1 < len(a) else default


def out(obj):
    sys.stdout.write(json.dumps(obj))
    sys.stdout.flush()


# ---------------------------------------------------------------- preprocessing (OpenCV)
def load(path):
    img = cv2.imread(path, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError('cannot read image ' + os.path.basename(path))
    h, w = img.shape[:2]
    s = min(1.0, float(MAX_SIDE) / max(h, w))
    if s < 1:
        img = cv2.resize(img, (int(round(w * s)), int(round(h * s))), interpolation=cv2.INTER_AREA)
    return img


def features(bgr):
    """(6, H, W) float32: R, G, B / 255 and H / 180, S / 255, V / 255."""
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).astype(np.float32)
    rgb = bgr[:, :, ::-1].astype(np.float32) / 255.0
    f = np.concatenate([rgb, hsv / np.array([180.0, 255.0, 255.0], np.float32)], axis=2)
    return np.ascontiguousarray(f.transpose(2, 0, 1))


CTX = 15  # context window (pixels) of the average-pool branch


def with_context(feat):
    """(12, H, W): the 6 channels plus their mean over a CTX x CTX window (zero padding excluded), exactly what the
    ONNX graph computes with AveragePool(count_include_pad=0) before the first convolution."""
    ones = np.ones(feat.shape[1:], np.float32)
    n = cv2.boxFilter(ones, -1, (CTX, CTX), normalize=False, borderType=cv2.BORDER_CONSTANT)
    ctx = np.stack([cv2.boxFilter(c, -1, (CTX, CTX), normalize=False, borderType=cv2.BORDER_CONSTANT) / n for c in feat])
    return np.concatenate([feat, ctx.astype(np.float32)])


def exg_mask(bgr):
    """Vegetation mask from the excess-green index with an Otsu threshold, cleaned by morphology."""
    b, g, r = [c.astype(np.float32) for c in cv2.split(bgr)]
    exg = 2 * g - r - b
    e8 = cv2.normalize(exg, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    _, m = cv2.threshold(e8, 0, 1, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, k)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, k)
    return m


# ---------------------------------------------------------------- synthetic data
def blob(shape, rng, cy, cx, ry, rx):
    yy, xx = np.mgrid[0:shape[0], 0:shape[1]].astype(np.float32)
    ang = rng.uniform(0, np.pi)
    dy, dx = yy - cy, xx - cx
    u = (dx * np.cos(ang) + dy * np.sin(ang)) / rx
    v = (-dx * np.sin(ang) + dy * np.cos(ang)) / ry
    d = u * u + v * v
    return np.clip(1.5 - d, 0, 1)  # soft-edged ellipse


def green_mask(bgr):
    """Strict vegetation mask: green hue, saturated and not dark (OpenCV HSV), and positive excess green."""
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    b, g, r = [c.astype(np.int16) for c in cv2.split(bgr)]
    m = ((hsv[:, :, 0] >= 30) & (hsv[:, :, 0] <= 90) & (hsv[:, :, 1] >= 60) & (hsv[:, :, 2] >= 40) & (2 * g - r - b > 20)).astype(np.uint8)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    return cv2.morphologyEx(m, cv2.MORPH_OPEN, k)


def draw_leaves(img, rng):
    """Paint 3-9 leaves (shaded ellipses with a midrib and veins) and return the leaf mask."""
    h, w = img.shape[:2]
    leaf = np.zeros((h, w), np.uint8)
    f = img.astype(np.float32)
    for _ in range(rng.randint(3, 10)):
        cy, cx = rng.randint(0, h), rng.randint(0, w)
        ax, ay, ang = int(rng.uniform(18, 60)), int(rng.uniform(10, 30)), float(rng.uniform(0, 180))
        m = np.zeros((h, w), np.uint8)
        cv2.ellipse(m, (cx, cy), (ax, ay), ang, 0, 360, 1, -1)
        hue = rng.uniform(35, 75)
        base = cv2.cvtColor(np.uint8([[[hue, rng.uniform(120, 230), rng.uniform(90, 200)]]]), cv2.COLOR_HSV2BGR)[0, 0].astype(np.float32)
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        shade = 0.8 + 0.4 * ((xx - cx) * np.cos(np.radians(ang)) + (yy - cy) * np.sin(np.radians(ang))) / (2.0 * ax)
        tex = base[None, None, :] * shade[..., None] * (1 + 0.06 * rng.randn(h, w, 1).astype(np.float32))
        vein = np.zeros((h, w), np.uint8)
        dx, dy = np.cos(np.radians(ang)), np.sin(np.radians(ang))
        cv2.line(vein, (int(cx - dx * ax), int(cy - dy * ax)), (int(cx + dx * ax), int(cy + dy * ax)), 1, 1)
        for t in np.linspace(-0.7, 0.7, 5):
            px, py = cx + dx * ax * t, cy + dy * ax * t
            for sgn in (-1, 1):
                cv2.line(vein, (int(px), int(py)), (int(px + (dx * 0.4 - sgn * dy) * ay), int(py + (dy * 0.4 + sgn * dx) * ay)), 1, 1)
        tex = np.where(vein[..., None] > 0, tex * 1.15 + 15, tex)
        sel = m > 0
        f[sel] = tex[sel]
        leaf[sel] = 1
    np.copyto(img, np.clip(f, 0, 255).astype(np.uint8))
    return leaf


def synth(photos, outdir, n, seed, kinds_fixed=None, severity=None, size=192):
    """Synthetic labelled images. kinds_fixed (list of 2/3/4) and severity (0-1) give controlled symptoms (demo field
    photos of a disease that spreads); without them the kinds and spot counts are random (training set)."""
    rng = np.random.RandomState(seed)
    files = sorted(f for f in os.listdir(photos) if f.lower().endswith(('.jpg', '.jpeg', '.png')))
    if not files:
        raise ValueError('no photos in ' + photos)
    if not os.path.isdir(outdir):
        os.makedirs(outdir)
    made = []
    for i in range(n):
        src = load(os.path.join(photos, files[i % len(files)]))
        side = int(min(src.shape[:2]) * rng.uniform(0.45, 0.8))
        y0 = rng.randint(0, src.shape[0] - side + 1)
        x0 = rng.randint(0, src.shape[1] - side + 1)
        img = cv2.resize(src[y0:y0 + side, x0:x0 + side], (size, size), interpolation=cv2.INTER_AREA)
        if rng.rand() < 0.5:
            img = img[:, ::-1].copy()
        img = np.clip(img.astype(np.float32) * rng.uniform(0.85, 1.15) + rng.uniform(-12, 12), 0, 255).astype(np.uint8)
        # Leaves: the photo's own clearly green pixels, plus drawn leaves on top (exact masks)
        leaf = green_mask(img)
        drawn = draw_leaves(img, rng)
        leaf = np.maximum(leaf, drawn)
        mask = leaf.copy()  # 1 = healthy leaf
        f = img.astype(np.float32)
        if kinds_fixed is not None:
            kinds = list(kinds_fixed)
        else:
            kinds = [k for k in (2, 3, 4) if rng.rand() < 0.6] if rng.rand() > 0.15 else []
        for k in kinds:
            spots = rng.randint(2, 7) if severity is None else int(round(float(severity) * 10))
            for _ in range(spots):
                ys, xs = np.nonzero(leaf)
                if len(ys) < 50:
                    break
                j = rng.randint(len(ys))
                if k == 2:
                    a = blob(leaf.shape, rng, ys[j], xs[j], rng.uniform(6, 16), rng.uniform(8, 22)) * leaf
                    col = np.array([50, 205, 225], np.float32)  # yellow (BGR)
                    alpha = a * 0.8
                elif k == 3:
                    a = blob(leaf.shape, rng, ys[j], xs[j], rng.uniform(3, 7), rng.uniform(3, 7)) * leaf
                    col = np.array([25, 50, 85], np.float32)  # dark brown
                    alpha = np.clip(a * 1.3, 0, 0.95)
                else:
                    a = blob(leaf.shape, rng, ys[j], xs[j], rng.uniform(5, 12), rng.uniform(6, 16)) * leaf
                    a = cv2.GaussianBlur(a * (0.7 + 0.3 * rng.rand(*leaf.shape).astype(np.float32)), (3, 3), 0)
                    col = np.array([232, 236, 238], np.float32)  # white powder
                    alpha = np.clip(a * 1.1, 0, 0.85)
                f = f * (1 - alpha[..., None]) + col * alpha[..., None]
                mask[(alpha > 0.4) & (leaf > 0)] = k
        img = np.clip(f + rng.normal(0, 2, f.shape), 0, 255).astype(np.uint8)
        name = 'syn_%03d' % i
        cv2.imwrite(os.path.join(outdir, name + '.png'), img)
        cv2.imwrite(os.path.join(outdir, name + '_mask.png'), mask.astype(np.uint8))
        made.append({'name': name, 'photo': files[i % len(files)], 'classes': [int(c) for c in np.unique(mask)]})
    return made


# ---------------------------------------------------------------- model (numpy)
def patches(feat, ys, xs):
    """3x3 patches (zero padded, like the ONNX conv) at (ys, xs): (N, 54) in (channel, ky, kx) order."""
    p = np.pad(feat, ((0, 0), (1, 1), (1, 1)))
    out_ = np.empty((len(ys), feat.shape[0], 3, 3), np.float32)
    for dy in range(3):
        for dx in range(3):
            out_[:, :, dy, dx] = p[:, ys + dy, xs + dx].T
    return out_.reshape(len(ys), -1)


def init(rng, hidden=32, n_cls=5, n_in=108):
    he = lambda fan: np.sqrt(2.0 / fan)  # noqa: E731
    return {'W1': (rng.randn(hidden, n_in) * he(n_in)).astype(np.float32), 'b1': np.zeros(hidden, np.float32),
            'W2': (rng.randn(hidden, hidden) * he(hidden)).astype(np.float32), 'b2': np.zeros(hidden, np.float32),
            'W3': (rng.randn(n_cls, hidden) * he(hidden)).astype(np.float32), 'b3': np.zeros(n_cls, np.float32)}


def forward(P, X):
    h1 = np.maximum(0, X @ P['W1'].T + P['b1'])
    h2 = np.maximum(0, h1 @ P['W2'].T + P['b2'])
    z = h2 @ P['W3'].T + P['b3']
    z = z - z.max(axis=1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=1, keepdims=True), (h1, h2)


def train_model(pairs, epochs, seed):
    rng = np.random.RandomState(seed)
    val = [p for i, p in enumerate(pairs) if i % 5 == 4]
    tr = [p for i, p in enumerate(pairs) if i % 5 != 4] or pairs
    # Balanced pixel sample: up to 4000 pixels of each class per image
    Xs, Ys = [], []
    for img, m in tr:
        f = with_context(features(img))
        for c in range(len(CLASSES)):
            ys, xs = np.nonzero(m == c)
            if not len(ys):
                continue
            k = rng.choice(len(ys), min(len(ys), 4000), replace=False)
            Xs.append(patches(f, ys[k], xs[k]))
            Ys.append(np.full(len(k), c, np.int64))
    X = np.concatenate(Xs)
    Y = np.concatenate(Ys)
    counts = np.bincount(Y, minlength=len(CLASSES)).astype(np.float32)
    cw = np.where(counts > 0, np.sqrt(counts.sum() / (len(CLASSES) * np.maximum(counts, 1))), 0).astype(np.float32)  # sqrt-balanced: rare symptoms count more, without flooding the canopy with false positives
    P = init(rng)
    M = {k: np.zeros_like(v) for k, v in P.items()}
    V = {k: np.zeros_like(v) for k, v in P.items()}
    lr, b1, b2, t = 0.003, 0.9, 0.999, 0
    bs = 1024
    for ep in range(epochs):
        order = rng.permutation(len(X))
        for s in range(0, len(X), bs):
            idx = order[s:s + bs]
            x, y = X[idx], Y[idx]
            p, (h1, h2) = forward(P, x)
            w = cw[y]
            g = p.copy()
            g[np.arange(len(y)), y] -= 1
            g *= (w / w.sum())[:, None]
            G = {'W3': g.T @ h2, 'b3': g.sum(0)}
            d2 = (g @ P['W3']) * (h2 > 0)
            G['W2'] = d2.T @ h1
            G['b2'] = d2.sum(0)
            d1 = (d2 @ P['W2']) * (h1 > 0)
            G['W1'] = d1.T @ x
            G['b1'] = d1.sum(0)
            t += 1
            for k in P:
                M[k] = b1 * M[k] + (1 - b1) * G[k]
                V[k] = b2 * V[k] + (1 - b2) * G[k] * G[k]
                P[k] -= (lr * (M[k] / (1 - b1 ** t)) / (np.sqrt(V[k] / (1 - b2 ** t)) + 1e-8)).astype(np.float32)
        lr *= 0.7
    return P, tr, val, counts


def predict_np(P, feat):
    c, h, w = feat.shape
    ys, xs = np.mgrid[0:h, 0:w]
    prob, _ = forward(P, patches(feat, ys.ravel(), xs.ravel()))
    return prob.reshape(h, w, -1)


# ---------------------------------------------------------------- ONNX export (protobuf wire format by hand)
def varint(n):
    b = bytearray()
    while True:
        x = n & 0x7F
        n >>= 7
        if n:
            b.append(x | 0x80)
        else:
            b.append(x)
            return bytes(b)


def key(field, wire):
    return varint((field << 3) | wire)


def f_int(field, n):
    return key(field, 0) + varint(n)


def f_bytes(field, data):
    if isinstance(data, str):
        data = data.encode('utf-8')
    return key(field, 2) + varint(len(data)) + data


def tensor(name, arr):
    arr = np.ascontiguousarray(arr, dtype=np.float32)
    msg = b''.join(f_int(1, d) for d in arr.shape)          # dims
    msg += f_int(2, 1)                                      # data_type FLOAT
    msg += f_bytes(8, name)                                 # name
    msg += f_bytes(9, arr.tobytes())                        # raw_data (little-endian)
    return msg


def attr_ints(name, values):
    return f_bytes(1, name) + b''.join(f_int(8, v) for v in values) + f_int(20, 7)  # type INTS


def attr_int(name, v):
    return f_bytes(1, name) + f_int(3, v) + f_int(20, 2)  # type INT


def node(op, inputs, outputs, name, attrs=()):
    msg = b''.join(f_bytes(1, i) for i in inputs) + b''.join(f_bytes(2, o) for o in outputs) + f_bytes(3, name) + f_bytes(4, op)
    return msg + b''.join(f_bytes(5, a) for a in attrs)


def value_info(name, dims):
    shape = b''.join(f_bytes(1, f_int(1, d) if isinstance(d, int) else f_bytes(2, d)) for d in dims)
    tensor_type = f_int(1, 1) + f_bytes(2, shape)            # elem_type FLOAT, shape
    return f_bytes(1, name) + f_bytes(2, f_bytes(1, tensor_type))


def export_onnx(P, path):
    W1 = P['W1'].reshape(-1, 12, 3, 3)
    W2 = P['W2'].reshape(P['W2'].shape[0], P['W2'].shape[1], 1, 1)
    W3 = P['W3'].reshape(P['W3'].shape[0], P['W3'].shape[1], 1, 1)
    nodes = [
        node('AveragePool', ['x'], ['ctx'], 'context', [attr_ints('kernel_shape', [CTX, CTX]), attr_ints('pads', [CTX // 2] * 4), attr_ints('strides', [1, 1]), attr_int('count_include_pad', 0)]),
        node('Concat', ['x', 'ctx'], ['xc'], 'concat', [attr_int('axis', 1)]),
        node('Conv', ['xc', 'W1', 'b1'], ['h1'], 'conv1', [attr_ints('kernel_shape', [3, 3]), attr_ints('pads', [1, 1, 1, 1])]),
        node('Relu', ['h1'], ['r1'], 'relu1'),
        node('Conv', ['r1', 'W2', 'b2'], ['h2'], 'conv2', [attr_ints('kernel_shape', [1, 1])]),
        node('Relu', ['h2'], ['r2'], 'relu2'),
        node('Conv', ['r2', 'W3', 'b3'], ['z'], 'conv3', [attr_ints('kernel_shape', [1, 1])]),
        node('Softmax', ['z'], ['prob'], 'softmax', [attr_int('axis', 1)]),
    ]
    inits = [tensor('W1', W1), tensor('b1', P['b1']), tensor('W2', W2), tensor('b2', P['b2']), tensor('W3', W3), tensor('b3', P['b3'])]
    graph = b''.join(f_bytes(1, n) for n in nodes) + f_bytes(2, 'ghn_leaf_seg')
    graph += b''.join(f_bytes(5, t) for t in inits)
    graph += f_bytes(11, value_info('x', [1, 6, 'H', 'W'])) + f_bytes(12, value_info('prob', [1, len(CLASSES), 'H', 'W']))
    model = f_int(1, 7) + f_bytes(2, 'greenhouse-iims') + f_bytes(3, '1') + f_bytes(7, graph) + f_bytes(8, f_bytes(1, '') + f_int(2, 13))
    with open(path, 'wb') as fh:
        fh.write(model)
    return len(model)


# ---------------------------------------------------------------- inference (ONNX Runtime)
def session(path):
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.intra_op_num_threads = 2
    so.log_severity_level = 3
    return ort.InferenceSession(path, sess_options=so, providers=['CPUExecutionProvider'])


def classify(sess, bgr):
    prob = sess.run(['prob'], {'x': features(bgr)[None]})[0][0]  # (5, H, W)
    return prob


def analyse(prob, bgr):
    cls = prob.argmax(axis=0).astype(np.uint8)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    clean = np.zeros_like(cls)
    for c in range(1, len(CLASSES)):  # remove speckle per class, background where nothing remains
        m = cv2.morphologyEx((cls == c).astype(np.uint8), cv2.MORPH_OPEN, k)
        clean[m > 0] = c
    canopy = int((clean > 0).sum())
    total = clean.size
    pct = {}
    lesions = {}
    for c in range(1, len(CLASSES)):
        n = int((clean == c).sum())
        pct[CLASSES[c]] = round(100.0 * n / canopy, 2) if canopy else 0.0
        if c >= 2:
            num, _, stats, _ = cv2.connectedComponentsWithStats((clean == c).astype(np.uint8), connectivity=8)
            lesions[CLASSES[c]] = int(sum(1 for i in range(1, num) if stats[i, cv2.CC_STAT_AREA] >= 6))
    symptom = round(sum(pct[CLASSES[c]] for c in (2, 3, 4)), 2)
    top = max((2, 3, 4), key=lambda c: pct[CLASSES[c]])
    conf = float(prob.max(axis=0)[clean > 0].mean()) if canopy else None
    overlay = bgr.copy()
    for c in range(2, len(CLASSES)):
        overlay[clean == c] = (0.35 * overlay[clean == c] + 0.65 * np.array(COLORS[c])).astype(np.uint8)
    edges = cv2.Canny((clean > 0).astype(np.uint8) * 255, 50, 150)
    overlay[edges > 0] = (0, 255, 0)
    return {'width': int(bgr.shape[1]), 'height': int(bgr.shape[0]), 'canopy_pct': round(100.0 * canopy / total, 2), 'class_pct': pct, 'symptom_pct': symptom,
            'top_class': CLASSES[top] if pct[CLASSES[top]] > 0 else 'healthy', 'lesions': lesions, 'confidence': None if conf is None else round(conf, 3)}, overlay, clean


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'ping'
    if cmd == 'ping':
        import onnxruntime as ort
        return out({'numpy': np.__version__, 'opencv': cv2.__version__, 'onnxruntime': ort.__version__, 'classes': CLASSES})
    if cmd == 'synth':
        kinds = arg('--kinds')
        made = synth(arg('--photos'), arg('--out'), int(arg('--n', '80')), int(arg('--seed', '1')),
                     [int(k) for k in kinds.split(',') if k] if kinds is not None else None,
                     float(arg('--severity')) if arg('--severity') is not None else None, int(arg('--size', '192')))
        return out({'images': made, 'synthetic': True})
    if cmd == 'train':
        data, path = arg('--data'), arg('--out')
        names = sorted(f[:-9] for f in os.listdir(data) if f.endswith('_mask.png'))
        pairs = []
        for n in names:
            img = cv2.imread(os.path.join(data, n + '.png'), cv2.IMREAD_COLOR)
            m = cv2.imread(os.path.join(data, n + '_mask.png'), cv2.IMREAD_GRAYSCALE)
            if img is None or m is None or img.shape[:2] != m.shape[:2]:
                continue
            pairs.append((img, np.minimum(m, len(CLASSES) - 1)))
        if len(pairs) < 5:
            raise ValueError('need at least 5 labelled images, found %d' % len(pairs))
        P, tr, val, counts = train_model(pairs, int(arg('--epochs', '12')), int(arg('--seed', '1')))
        size = export_onnx(P, path)
        sess = session(path)
        # Validation: pixel accuracy and IoU per class on the held-out images; ONNX Runtime vs numpy agreement
        acc_n = acc_d = 0
        inter = np.zeros(len(CLASSES))
        union = np.zeros(len(CLASSES))
        maxdiff = 0.0
        for img, m in (val or tr[:3]):
            p_ort = classify(sess, img)
            p_np = predict_np(P, with_context(features(img))).transpose(2, 0, 1)
            maxdiff = max(maxdiff, float(np.abs(p_ort - p_np).max()))
            pred = p_ort.argmax(axis=0)
            acc_n += int((pred == m).sum())
            acc_d += m.size
            for c in range(len(CLASSES)):
                inter[c] += np.logical_and(pred == c, m == c).sum()
                union[c] += np.logical_or(pred == c, m == c).sum()
        ious = {CLASSES[c]: (round(float(inter[c] / union[c]), 3) if union[c] else None) for c in range(len(CLASSES))}
        present = [v for v in ious.values() if v is not None]
        return out({'file': os.path.basename(path), 'bytes': size, 'n_train': len(tr), 'n_val': len(val), 'pixels': {CLASSES[i]: int(counts[i]) for i in range(len(CLASSES))},
                    'pixel_acc': round(acc_n / float(acc_d), 4) if acc_d else None, 'iou': ious, 'miou': round(sum(present) / len(present), 3) if present else None,
                    'ort_vs_numpy_max_abs_diff': maxdiff, 'opset': 13, 'input': 'x [1,6,H,W]', 'output': 'prob [1,5,H,W]', 'classes': CLASSES})
    if cmd == 'infer':
        sess = session(arg('--model'))
        bgr = load(arg('--image'))
        res, overlay, clean = analyse(classify(sess, bgr), bgr)
        if arg('--overlay'):
            cv2.imwrite(arg('--overlay'), overlay)
        if arg('--mask'):
            cv2.imwrite(arg('--mask'), clean)
        res['engine'] = 'python: OpenCV ' + cv2.__version__ + ' + ONNX Runtime'
        return out(res)
    raise ValueError('unknown command ' + cmd)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:  # report as JSON; the caller shows the message
        out({'error': str(e)})
        sys.exit(2)
