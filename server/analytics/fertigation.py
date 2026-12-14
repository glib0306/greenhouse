"""
Greenhouse IIMS - root-zone response model for fertigation control (Python 3.7, numpy + ONNX Runtime from analytics/pylib).

  python fertigation.py train --out MODEL.onnx [--card MODEL.json] [--n 24000] [--seed 7] [--epochs 120] [--extra RUNS.csv]
      Generates SYNTHETIC training cases from the root-zone simulation below, optionally adds logged irrigation runs
      (CSV exported by the API from fert_runs: the 8 inputs, drain_ec, drain_ph, source), trains a small MLP in numpy,
      holds out 20 % for validation, exports ONNX (hand-written protobuf, opset 13, Gemm + Relu), checks that ONNX
      Runtime reproduces the numpy output and writes a JSON card (what it was trained on, metrics).
  python fertigation.py predict --model MODEL.onnx --x "2.5,5.8,1.5,3.0,6.2,8,35,22"
      Prediction for one input row (JSON).

Model inputs (x, float32 [N, 8]), in this order:
  supply_ec   EC of the supply / injection line during the run (mS/cm)
  supply_ph   pH of the supply line during the run
  vol_l_m2    irrigation volume of the run per m2 of drip section (L/m2)
  prev_ec     drain EC before the run (mS/cm)
  prev_ph     drain pH before the run
  rad_mol     PAR light sum since the previous run (mol/m2)
  moisture    substrate volumetric moisture at the start of the run (%)
  temp        air temperature (degC)
Outputs (y, float32 [N, 2]): drain EC (mS/cm) and drain pH after the run.

ROOT-ZONE SIMULATION (the same equations run in server/src/cps/simModel.js, class RootZone):
  * Substrate pore volume SLAB_L = 12 L/m2; water W = moisture/100 * SLAB_L; field capacity W_fc = FC * SLAB_L.
  * Between runs the crop transpires T = T_PER_MOL * rad_mol * f(temp) L/m2, f = max(0.3, 1 + 0.03 (temp - 20)).
    Ions are taken up at UPTAKE_C times the slab concentration (< 1, so salts accumulate: EC rises with light).
    Nitrate uptake releases OH-: pH rises ALK_PER_L per L transpired; the substrate buffers it towards PH_EQ.
  * During the run each increment dv of supply solution: if the slab is below field capacity it mixes completely;
    above it a share (1 - ETA) of dv bypasses straight to the drain (preferential flow) and the rest mixes; water
    above field capacity drains at the slab concentration. pH is mixed linearly by volume (an approximation of
    the proton balance, adequate in the 5-8 range).
  * Drain sensor = volume-weighted mean of the run's drainage (drain tray) when more than 0.02 L/m2 drained,
    otherwise the slab pore water (in-slab probe). Sensor noise: EC 2 % (1 sigma), pH 0.03.
This is a SYNTHETIC process model with textbook-scale constants, not a calibrated crop: the model learns this
simulation, and its card says so.
"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'pylib'))
# Desktop installs ship without pylib: GHN_PYLIB may point at a folder with numpy / OpenCV / ONNX Runtime for Python 3.7
if os.environ.get('GHN_PYLIB'):
    sys.path.insert(0, os.environ['GHN_PYLIB'])
sys.path.insert(0, HERE)

import numpy as np  # noqa: E402

# Hand-written ONNX protobuf writer shared with the vision model
from vision import f_int, f_bytes, tensor, node, value_info  # noqa: E402

FEATURES = ['supply_ec', 'supply_ph', 'vol_l_m2', 'prev_ec', 'prev_ph', 'rad_mol', 'moisture', 'temp']
OUTPUTS = ['drain_ec', 'drain_ph']
# Sampling ranges of the synthetic cases (the operating envelope of the dosing controller)
RANGES = {'supply_ec': (0.4, 4.5), 'supply_ph': (4.5, 7.5), 'vol_l_m2': (0.1, 4.0), 'prev_ec': (0.8, 7.0), 'prev_ph': (5.0, 8.0),
          'rad_mol': (0.0, 30.0), 'moisture': (20.0, 58.0), 'temp': (12.0, 34.0)}

SLAB_L = 12.0
FC = 0.45
ETA = 0.7
UPTAKE_C = 0.6
T_PER_MOL = 0.12
ALK_PER_L = 0.06
PH_BUF = 0.10
PH_EQ = 6.2
MIN_DRAIN = 0.02


def arg(name, default=None):
    a = sys.argv
    return a[a.index(name) + 1] if name in a and a.index(name) + 1 < len(a) else default


def out(obj):
    sys.stdout.write(json.dumps(obj))
    sys.stdout.flush()


# ---------------------------------------------------------------- root-zone simulation
def simulate(sec, sph, vol, pec, pph, rad, moist, temp, rng=None):
    tf = max(0.3, 1 + 0.03 * (temp - 20))
    w = moist / 100.0 * SLAB_L
    t_total = T_PER_MOL * rad * tf
    # Transpiration since the last run (the slab held w + T before it): concentrate salts, raise pH
    wc = w + t_total
    ec, ph = pec, pph
    s = ec * wc
    n = 20
    dt_ = t_total / n
    for _ in range(n):
        s -= UPTAKE_C * ec * dt_
        wc -= dt_
        ec = s / wc
        ph += ALK_PER_L * dt_ + PH_BUF * dt_ * (PH_EQ - ph)
    # The run
    wfc = FC * SLAB_L
    steps = 40
    dv = vol / steps
    d_sum = d_ec = d_ph = 0.0
    for _ in range(steps):
        over = wc + dv - wfc
        if over <= 0:
            ec = (ec * wc + sec * dv) / (wc + dv)
            ph = (ph * wc + sph * dv) / (wc + dv)
            wc += dv
            continue
        b = min(over, (1 - ETA) * dv)
        m = dv - b
        ec = (ec * wc + sec * m) / (wc + m)
        ph = (ph * wc + sph * m) / (wc + m)
        wc += m
        d = max(0.0, wc - wfc)
        wc -= d
        d_sum += b + d
        d_ec += sec * b + ec * d
        d_ph += sph * b + ph * d
    if d_sum > MIN_DRAIN:
        dec, dph = d_ec / d_sum, d_ph / d_sum
    else:
        dec, dph = ec, ph
    if rng is not None:
        dec *= 1 + 0.02 * rng.standard_normal()
        dph += 0.03 * rng.standard_normal()
    return dec, dph, d_sum


def synth(n, seed):
    rng = np.random.default_rng(seed)
    X = np.zeros((n, len(FEATURES)), dtype=np.float64)
    for j, f in enumerate(FEATURES):
        lo, hi = RANGES[f]
        X[:, j] = rng.uniform(lo, hi, n)
    Y = np.zeros((n, 2))
    drained = 0
    for i in range(n):
        dec, dph, d = simulate(*X[i], rng=rng)
        Y[i] = (dec, dph)
        drained += d > MIN_DRAIN
    return X, Y, int(drained)


def load_extra(path):
    rows, src = [], {}
    with open(path) as fh:
        head = fh.readline().strip().split(',')
        idx = [head.index(c) for c in FEATURES + OUTPUTS]
        si = head.index('source') if 'source' in head else -1
        for line in fh:
            p = line.strip().split(',')
            if len(p) < len(head):
                continue
            try:
                rows.append([float(p[i]) for i in idx])
            except ValueError:
                continue
            k = p[si] if si >= 0 else 'unknown'
            src[k] = src.get(k, 0) + 1
    a = np.array(rows, dtype=np.float64).reshape(-1, len(FEATURES) + 2)
    return a[:, :len(FEATURES)], a[:, len(FEATURES):], src


# ---------------------------------------------------------------- MLP (numpy)
def init(rng, sizes):
    P = {}
    for k in range(len(sizes) - 1):
        P['W%d' % (k + 1)] = rng.standard_normal((sizes[k], sizes[k + 1])) * np.sqrt(2.0 / sizes[k])
        P['b%d' % (k + 1)] = np.zeros(sizes[k + 1])
    return P


def forward(P, X):
    h1 = np.maximum(0, X @ P['W1'] + P['b1'])
    h2 = np.maximum(0, h1 @ P['W2'] + P['b2'])
    return h1, h2, h2 @ P['W3'] + P['b3']


def train(X, Y, epochs, seed, hidden=32):
    rng = np.random.default_rng(seed)
    P = init(rng, [X.shape[1], hidden, hidden, Y.shape[1]])
    M = {k: np.zeros_like(v) for k, v in P.items()}
    V = {k: np.zeros_like(v) for k, v in P.items()}
    lr, b1, b2, eps, t = 3e-3, 0.9, 0.999, 1e-8, 0
    n = X.shape[0]
    bs = 256
    for ep in range(epochs):
        if ep == int(epochs * 0.6) or ep == int(epochs * 0.85):
            lr *= 0.3
        perm = rng.permutation(n)
        for s in range(0, n, bs):
            idx = perm[s:s + bs]
            x, y = X[idx], Y[idx]
            h1, h2, z = forward(P, x)
            g = 2 * (z - y) / len(idx)
            G = {'W3': h2.T @ g, 'b3': g.sum(0)}
            g2 = (g @ P['W3'].T) * (h2 > 0)
            G['W2'] = h1.T @ g2
            G['b2'] = g2.sum(0)
            g1 = (g2 @ P['W2'].T) * (h1 > 0)
            G['W1'] = x.T @ g1
            G['b1'] = g1.sum(0)
            t += 1
            for k in P:
                M[k] = b1 * M[k] + (1 - b1) * G[k]
                V[k] = b2 * V[k] + (1 - b2) * G[k] ** 2
                P[k] -= lr * (M[k] / (1 - b1 ** t)) / (np.sqrt(V[k] / (1 - b2 ** t)) + eps)
    return P


def fold(P, xm, xs, ym, ys):
    """Fold input standardisation into the first layer and output scaling into the last, so the ONNX graph takes raw units."""
    Q = dict(P)
    Q['W1'] = P['W1'] / xs[:, None]
    Q['b1'] = P['b1'] - (xm / xs) @ P['W1']
    Q['W3'] = P['W3'] * ys[None, :]
    Q['b3'] = P['b3'] * ys + ym
    return Q


def metrics(y, p):
    res = {}
    for j, name in enumerate(OUTPUTS):
        e = p[:, j] - y[:, j]
        ss = ((y[:, j] - y[:, j].mean()) ** 2).sum()
        res[name] = {'mae': round(float(np.abs(e).mean()), 4), 'rmse': round(float(np.sqrt((e ** 2).mean())), 4),
                     'r2': round(float(1 - (e ** 2).sum() / ss), 4) if ss > 0 else None}
    return res


# ---------------------------------------------------------------- ONNX export (Gemm + Relu, opset 13)
def export_onnx(Q, path):
    nodes = [
        node('Gemm', ['x', 'W1', 'b1'], ['h1'], 'fc1'), node('Relu', ['h1'], ['r1'], 'relu1'),
        node('Gemm', ['r1', 'W2', 'b2'], ['h2'], 'fc2'), node('Relu', ['h2'], ['r2'], 'relu2'),
        node('Gemm', ['r2', 'W3', 'b3'], ['y'], 'fc3'),
    ]
    inits = [tensor(k, Q[k]) for k in ['W1', 'b1', 'W2', 'b2', 'W3', 'b3']]
    graph = b''.join(f_bytes(1, n) for n in nodes) + f_bytes(2, 'ghn_rootzone_response')
    graph += b''.join(f_bytes(5, t) for t in inits)
    graph += f_bytes(11, value_info('x', ['N', len(FEATURES)])) + f_bytes(12, value_info('y', ['N', len(OUTPUTS)]))
    model = f_int(1, 7) + f_bytes(2, 'greenhouse-iims') + f_bytes(3, '1') + f_bytes(7, graph) + f_bytes(8, f_bytes(1, '') + f_int(2, 13))
    with open(path, 'wb') as fh:
        fh.write(model)
    return len(model)


def session(path):
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.intra_op_num_threads = 1
    so.log_severity_level = 3
    return ort.InferenceSession(path, sess_options=so, providers=['CPUExecutionProvider'])


def cmd_train():
    path = arg('--out')
    if not path:
        raise ValueError('--out MODEL.onnx is required')
    card_path = arg('--card', path[:-5] + '.json' if path.endswith('.onnx') else path + '.json')
    n, seed, epochs = int(arg('--n', '24000')), int(arg('--seed', '7')), int(arg('--epochs', '120'))
    t0 = time.time()
    X, Y, drained = synth(n, seed)
    sources = {'synthetic_rootzone_simulation': n}
    extra = arg('--extra')
    if extra and os.path.exists(extra):
        Xe, Ye, src = load_extra(extra)
        if len(Xe):
            X, Y = np.vstack([X, Xe]), np.vstack([Y, Ye])
            for k, v in src.items():
                sources['logged_runs_' + k] = v
    rng = np.random.default_rng(seed + 1)
    perm = rng.permutation(len(X))
    n_val = len(X) // 5
    va, tr = perm[:n_val], perm[n_val:]
    xm, xs = X[tr].mean(0), X[tr].std(0) + 1e-9
    ym, ys = Y[tr].mean(0), Y[tr].std(0) + 1e-9
    P = train((X[tr] - xm) / xs, (Y[tr] - ym) / ys, epochs, seed)
    Q = fold(P, xm, xs, ym, ys)
    p_val = forward(Q, X[va])[2]
    m_val = metrics(Y[va], p_val)
    m_train = metrics(Y[tr], forward(Q, X[tr])[2])
    base = metrics(Y[va], X[va][:, [3, 4]])  # persistence baseline: drain stays where it was
    size = export_onnx(Q, path)
    sess = session(path)
    xv = X[va][:512].astype(np.float32)
    p_ort = sess.run(None, {'x': xv})[0]
    diff = float(np.abs(p_ort - forward(Q, xv.astype(np.float64))[2]).max())
    card = {
        'name': os.path.basename(path)[:-5] if path.endswith('.onnx') else os.path.basename(path),
        'kind': 'fertigation', 'algorithm': 'onnx-mlp',
        'trained_on': 'synthetic root-zone mass-balance and uptake simulation (documented in analytics/fertigation.py) - not measured data'
                      + ('; plus logged irrigation runs from the IIMS database (simulated readings unless the source says measured)' if len(sources) > 1 else ''),
        'sources': sources,
        'trained_at': time.strftime('%Y-%m-%d %H:%M:%S'),
        'n_train': int(len(tr)), 'n_val': int(len(va)), 'drained_share': round(drained / float(n), 3),
        'inputs': FEATURES, 'outputs': OUTPUTS, 'input_ranges': RANGES,
        'architecture': 'MLP 8-32-32-2 (Gemm, Relu); input standardisation folded into the first layer',
        'simulation': {'SLAB_L': SLAB_L, 'FC': FC, 'ETA': ETA, 'UPTAKE_C': UPTAKE_C, 'T_PER_MOL': T_PER_MOL, 'ALK_PER_L': ALK_PER_L, 'PH_BUF': PH_BUF, 'PH_EQ': PH_EQ},
        'metrics': {'val': m_val, 'train': m_train, 'persistence_baseline_val': base,
                    'ort_vs_numpy_max_abs_diff': diff, 'bytes': size, 'opset': 13, 'epochs': epochs, 'seconds': round(time.time() - t0, 1),
                    'input': 'x [N,8] float32', 'output': 'y [N,2] float32'}
    }
    with open(card_path, 'w') as fh:
        json.dump(card, fh, indent=1)
    out(card)


def cmd_predict():
    sess = session(arg('--model'))
    x = np.array([[float(v) for v in arg('--x').split(',')]], dtype=np.float32)
    y = sess.run(None, {'x': x})[0][0]
    out({'drain_ec': round(float(y[0]), 3), 'drain_ph': round(float(y[1]), 3), 'simulated': list(simulate(*x[0].astype(float))[:2])})


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'help'
    try:
        if cmd == 'train':
            cmd_train()
        elif cmd == 'predict':
            cmd_predict()
        elif cmd == 'ping':
            import onnxruntime as ort
            out({'numpy': np.__version__, 'onnxruntime': ort.__version__})
        else:
            out({'error': 'usage: fertigation.py train|predict|ping'})
    except Exception as e:  # noqa: BLE001
        out({'error': str(e)})


if __name__ == '__main__':
    main()
