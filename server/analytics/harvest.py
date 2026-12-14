"""
Greenhouse IIMS - harvest model: yield (kg/m2) and days from start to harvest per batch (Python 3.7, numpy only).

  python harvest.py train --csv FILE.csv --out MODEL.onnx [--meta FILE.meta.json] [--epochs 600] [--seed 1]
      FILE.csv comes from server/scripts/harvest-sim.js: one row per batch, feature columns f_<name>, targets
      y_kg_m2 and y_days, source 'sim' (simulated with the LUE crop model) or 'db' (completed harvests of the
      database - demo data in a demo install). Trains a small MLP in numpy (F -> 32 -> 16 -> 2, ReLU, Adam, MSE on
      standardised targets, L2), holds out a random 20 % of the simulated rows for validation, exports ONNX by hand
      (protobuf wire format, opset 13: Sub/Div standardisation, Gemm, Relu, Gemm, Relu, Gemm, Mul/Add
      de-standardisation, so the graph takes the raw features), checks ONNX Runtime against numpy and writes the
      model card MODEL.json (what it was trained on, metrics).

Database harvests get weight DB_WEIGHT in the loss (they are few). They are all used for training: their error is
reported in-sample and labelled so. Every output of this model is an estimate.
"""
import csv
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'pylib'))
# Desktop installs ship without pylib: GHN_PYLIB may point at a folder with numpy / OpenCV / ONNX Runtime for Python 3.7
if os.environ.get('GHN_PYLIB'):
    sys.path.insert(0, os.environ['GHN_PYLIB'])

import numpy as np  # noqa: E402

DB_WEIGHT = 10.0
TARGETS = ['kg_m2', 'days']


def arg(name, default=None):
    a = sys.argv
    return a[a.index(name) + 1] if name in a and a.index(name) + 1 < len(a) else default


def out(obj):
    sys.stdout.write(json.dumps(obj, indent=1))
    sys.stdout.write('\n')
    sys.stdout.flush()


# ---------------------------------------------------------------- ONNX export (protobuf wire format by hand)
# Same minimal writer as vision.py (copied so this script needs numpy only, not OpenCV).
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
    msg = b''.join(f_int(1, d) for d in arr.shape)
    msg += f_int(2, 1)
    msg += f_bytes(8, name)
    msg += f_bytes(9, arr.tobytes())
    return msg


def node(op, inputs, outputs, name, attrs=()):
    msg = b''.join(f_bytes(1, i) for i in inputs) + b''.join(f_bytes(2, o) for o in outputs) + f_bytes(3, name) + f_bytes(4, op)
    return msg + b''.join(f_bytes(5, a) for a in attrs)


def value_info(name, dims):
    shape = b''.join(f_bytes(1, f_int(1, d) if isinstance(d, int) else f_bytes(2, d)) for d in dims)
    tensor_type = f_int(1, 1) + f_bytes(2, shape)
    return f_bytes(1, name) + f_bytes(2, f_bytes(1, tensor_type))


def export_onnx(P, norm, n_feat, path):
    nodes = [
        node('Sub', ['x', 'x_mean'], ['xc'], 'center'),
        node('Div', ['xc', 'x_std'], ['xs'], 'scale'),
        node('Gemm', ['xs', 'W1', 'b1'], ['h1'], 'dense1'),
        node('Relu', ['h1'], ['r1'], 'relu1'),
        node('Gemm', ['r1', 'W2', 'b2'], ['h2'], 'dense2'),
        node('Relu', ['h2'], ['r2'], 'relu2'),
        node('Gemm', ['r2', 'W3', 'b3'], ['z'], 'dense3'),
        node('Mul', ['z', 'y_std'], ['zs'], 'unscale'),
        node('Add', ['zs', 'y_mean'], ['y'], 'uncenter'),
    ]
    inits = [tensor('x_mean', norm['xm']), tensor('x_std', norm['xs']), tensor('y_mean', norm['ym']), tensor('y_std', norm['ys'])]
    inits += [tensor(k, P[k]) for k in ('W1', 'b1', 'W2', 'b2', 'W3', 'b3')]
    graph = b''.join(f_bytes(1, n) for n in nodes) + f_bytes(2, 'ghn_harvest_mlp')
    graph += b''.join(f_bytes(5, t) for t in inits)
    graph += f_bytes(11, value_info('x', ['N', n_feat])) + f_bytes(12, value_info('y', ['N', 2]))
    model = f_int(1, 7) + f_bytes(2, 'greenhouse-iims') + f_bytes(3, '1') + f_bytes(7, graph) + f_bytes(8, f_bytes(1, '') + f_int(2, 13))
    with open(path, 'wb') as fh:
        fh.write(model)
    return len(model)


# ---------------------------------------------------------------- data
def load(path):
    with open(path, newline='') as fh:
        rows = list(csv.DictReader(fh))
    if not rows:
        raise ValueError('empty CSV')
    feats = [k[2:] for k in rows[0].keys() if k.startswith('f_')]
    X = np.array([[float(r['f_' + f]) for f in feats] for r in rows], np.float64)
    Y = np.array([[float(r['y_kg_m2']), float(r['y_days'])] for r in rows], np.float64)
    src = np.array([r['source'] for r in rows])
    crop = np.array([r['crop'] for r in rows])
    return feats, X, Y, src, crop


# ---------------------------------------------------------------- MLP (numpy)
def init(rng, n_in, h1=32, h2=16, n_out=2):
    he = lambda a, b: (rng.standard_normal((a, b)) * np.sqrt(2.0 / a))
    return {'W1': he(n_in, h1), 'b1': np.zeros(h1), 'W2': he(h1, h2), 'b2': np.zeros(h2), 'W3': he(h2, n_out) * 0.5, 'b3': np.zeros(n_out)}


def forward(P, X):
    h1 = X @ P['W1'] + P['b1']
    r1 = np.maximum(h1, 0)
    h2 = r1 @ P['W2'] + P['b2']
    r2 = np.maximum(h2, 0)
    z = r2 @ P['W3'] + P['b3']
    return z, (X, h1, r1, h2, r2)


def backward(P, cache, dz):
    X, h1, r1, h2, r2 = cache
    g = {'W3': r2.T @ dz, 'b3': dz.sum(0)}
    d2 = (dz @ P['W3'].T) * (h2 > 0)
    g['W2'] = r1.T @ d2
    g['b2'] = d2.sum(0)
    d1 = (d2 @ P['W2'].T) * (h1 > 0)
    g['W1'] = X.T @ d1
    g['b1'] = d1.sum(0)
    return g


def train(Xs, Ys, w, epochs, seed, lr=3e-3, l2=1e-4, batch=128):
    rng = np.random.default_rng(seed)
    P = init(rng, Xs.shape[1])
    m = {k: np.zeros_like(v) for k, v in P.items()}
    v = {k: np.zeros_like(x) for k, x in P.items()}
    t = 0
    n = len(Xs)
    for ep in range(epochs):
        lr_e = lr * (0.5 * (1 + np.cos(np.pi * ep / epochs)) * 0.9 + 0.1)  # cosine decay to 10 %
        idx = rng.permutation(n)
        for s in range(0, n, batch):
            b = idx[s:s + batch]
            z, cache = forward(P, Xs[b])
            wb = w[b][:, None]
            dz = 2 * wb * (z - Ys[b]) / (wb.sum() * Ys.shape[1])
            g = backward(P, cache, dz)
            t += 1
            for k in P:
                gk = g[k] + (l2 * P[k] if k.startswith('W') else 0)
                m[k] = 0.9 * m[k] + 0.1 * gk
                v[k] = 0.999 * v[k] + 0.001 * gk * gk
                P[k] -= lr_e * (m[k] / (1 - 0.9 ** t)) / (np.sqrt(v[k] / (1 - 0.999 ** t)) + 1e-8)
    return P


def metrics(y, p):
    err = p - y
    ss = ((y - y.mean()) ** 2).sum()
    return {'mae': float(np.abs(err).mean()), 'rmse': float(np.sqrt((err ** 2).mean())), 'r2': float(1 - (err ** 2).sum() / ss) if ss > 0 else None, 'n': int(len(y))}


def r(v, d=3):
    return None if v is None else round(v, d)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'ping':
        out({'numpy': np.__version__, 'python': sys.version.split()[0]})
        return
    if cmd != 'train':
        out({'error': 'usage: harvest.py train --csv FILE --out MODEL.onnx'})
        return
    csv_path = arg('--csv')
    path = arg('--out', os.path.join(HERE, 'models', 'harvest-yield.onnx'))
    meta_path = arg('--meta', csv_path[:-4] + '.meta.json' if csv_path and csv_path.endswith('.csv') else None)
    epochs = int(arg('--epochs', '600'))
    seed = int(arg('--seed', '1'))
    meta = {}
    if meta_path and os.path.exists(meta_path):
        with open(meta_path) as fh:
            meta = json.load(fh)

    feats, X, Y, src, crop = load(csv_path)
    rng = np.random.default_rng(seed)
    sim = np.where(src == 'sim')[0]
    dbi = np.where(src == 'db')[0]
    perm = rng.permutation(sim)
    n_val = int(round(0.2 * len(sim)))
    val = perm[:n_val]
    tr = np.concatenate([perm[n_val:], dbi])
    w = np.where(src == 'db', DB_WEIGHT, 1.0)

    xm = X[tr].mean(0)
    xs = X[tr].std(0)
    xs[xs < 1e-6] = 1.0
    ym = Y[tr].mean(0)
    ys = Y[tr].std(0)
    Xs = (X - xm) / xs
    Ys = (Y - ym) / ys
    t0 = time.time()
    P = train(Xs[tr], Ys[tr], w[tr], epochs, seed)
    secs = time.time() - t0

    def pred(idx):
        z, _ = forward(P, Xs[idx])
        return z * ys + ym

    pv = pred(val)
    pt = pred(tr[:len(tr) - len(dbi)])
    res = {'val': {}, 'train_sim': {}, 'db_in_sample': None, 'per_crop_val': {}}
    for j, t in enumerate(TARGETS):
        mv = metrics(Y[val, j], pv[:, j])
        mt = metrics(Y[tr[:len(tr) - len(dbi)], j], pt[:, j])
        res['val'][t + '_mae'] = r(mv['mae'])
        res['val'][t + '_rmse'] = r(mv['rmse'])
        res['val'][t + '_r2'] = r(mv['r2'])
        res['train_sim'][t + '_mae'] = r(mt['mae'])
        res['train_sim'][t + '_r2'] = r(mt['r2'])
    res['val']['n'] = int(len(val))
    if len(dbi):
        pd = pred(dbi)
        res['db_in_sample'] = {'n': int(len(dbi)), 'kg_m2_mae': r(float(np.abs(pd[:, 0] - Y[dbi, 0]).mean())), 'days_mae': r(float(np.abs(pd[:, 1] - Y[dbi, 1]).mean())),
                               'note': 'in-sample: these harvests are in the training set (weight %g)' % DB_WEIGHT}
    for c in sorted(set(crop[val])):
        k = val[crop[val] == c]
        pk = pred(k)
        res['per_crop_val'][c] = {'n': int(len(k)), 'kg_m2_mae': r(float(np.abs(pk[:, 0] - Y[k, 0]).mean())), 'kg_m2_mean': r(float(Y[k, 0].mean())),
                                  'days_mae': r(float(np.abs(pk[:, 1] - Y[k, 1]).mean()), 1), 'days_mean': r(float(Y[k, 1].mean()), 1)}

    norm = {'xm': xm, 'xs': xs, 'ym': ym, 'ys': ys}
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    nbytes = export_onnx(P, norm, len(feats), path)

    # ONNX Runtime must reproduce the numpy forward pass
    diff = None
    try:
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.log_severity_level = 3
        sess = ort.InferenceSession(path, sess_options=so, providers=['CPUExecutionProvider'])
        yo = sess.run(['y'], {'x': X[val].astype(np.float32)})[0]
        diff = float(np.abs(yo - pv).max())
    except ImportError:
        diff = None

    n_sim, n_db = int(len(sim)), int(len(dbi))
    db_kind = 'demo-database harvests' if meta.get('db_is_demo', True) else 'database harvests'
    card = {
        'name': 'harvest-yield',
        'trained_on': '%d simulated batches from the LUE crop model (server/src/lib/cropModel.js, simulated climates) + %d %s - not field-measured' % (n_sim, n_db, db_kind),
        'estimate': 'Every output is a model estimate, not a measurement.',
        'trained_at': time.strftime('%Y-%m-%d %H:%M:%S'),
        'n_sim': n_sim, 'n_db': n_db, 'n_train': int(len(tr)), 'n_val': int(len(val)),
        'validation': 'random 20 %% of the simulated batches held out (seed %d); database harvests all in training (weight %g), their error is in-sample' % (seed, DB_WEIGHT),
        'source': {'database': meta.get('database'), 'db_is_demo': meta.get('db_is_demo'), 'crops': meta.get('crops'), 'calibrated_lue_crops': meta.get('calibrated_lue', 0),
                   'generator': 'server/scripts/harvest-sim.js', 'trainer': 'server/analytics/harvest.py'},
        'simulation': 'Daily climate ~40 N: outdoor DLI 27 +/- 17 mol/m2/d with cloud noise x transmission 0.55-0.75 (+ optional lighting), temperature = crop optimum + control offset +/- seasonal over/under-heating, CO2 400-1000 ppm; '
                      'harvest day by a thermal-time rule (base = crop minimum - 10 C, light-modulated) reaching the nominal cycle; yield = crop-model fresh weight at that day with LUE +/-15 %.',
        'algorithm': 'MLP %d-32-16-2 (Gemm + Relu), Adam, %d epochs, MSE on standardised targets, L2 1e-4' % (len(feats), epochs),
        'features': feats,
        'feature_ranges': {f: [r(float(X[tr, j].min()), 4), r(float(X[tr, j].max()), 4)] for j, f in enumerate(feats)},
        'targets': ['yield_kg_m2', 'days_to_harvest'],
        'onnx': {'input': 'x [N,%d] float32 raw features (order above)' % len(feats), 'output': 'y [N,2]: yield kg/m2, days from start to harvest', 'opset': 13, 'bytes': nbytes,
                 'ort_vs_numpy_max_abs_diff': diff},
        'metrics': res,
        'train_seconds': round(secs, 1),
    }
    with open(path[:-5] + '.json', 'w') as fh:
        json.dump(card, fh, indent=1)
    out({'ok': True, 'file': path, 'bytes': nbytes, 'trained_on': card['trained_on'], 'metrics': res, 'ort_vs_numpy_max_abs_diff': diff, 'seconds': round(secs, 1)})


if __name__ == '__main__':
    try:
        main()
    except Exception as e:  # noqa: BLE001
        out({'error': str(e)})
        sys.exit(1)
