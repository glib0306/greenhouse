"""
Greenhouse IIMS - local forecasting (Python 3.7, standard library only).

Reads JSON from stdin:
  {"horizon": 7, "series": {"production_kg": [["YYYY-MM-DD", value], ...], ...}}
Writes JSON to stdout with, per series, a forecast and an uncertainty band:
  {"method": "...", "forecasts": {"production_kg": {"points": [...], "n": 12, "r2": 0.4, ...}}}

Method: ordinary least-squares linear trend on daily-aggregated values, with a
residual-based ~90% prediction interval. With fewer than 5 points the series is
reported as insufficient - nothing is extrapolated from too little data.
"""
import json
import math
import sys
from datetime import date, timedelta


def parse(d):
    y, m, dd = (int(x) for x in str(d)[:10].split("-"))
    return date(y, m, dd)


def fit(points):
    """OLS y = a + b*x, x in days since first observation."""
    x0 = points[0][0]
    xs = [(p[0] - x0).days for p in points]
    ys = [p[1] for p in points]
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx == 0:
        return x0, my, 0.0, 0.0, 0.0
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    a = my - b * mx
    resid = [y - (a + b * x) for x, y in zip(xs, ys)]
    sse = sum(r * r for r in resid)
    sst = sum((y - my) ** 2 for y in ys)
    r2 = 1 - sse / sst if sst > 0 else 0.0
    sigma = math.sqrt(sse / (n - 2)) if n > 2 else 0.0
    return x0, a, b, r2, sigma


def forecast(series, horizon):
    pts = sorted((parse(d), float(v)) for d, v in series if v is not None)
    if len(pts) < 5:
        return {"status": "insufficient_data", "n": len(pts), "points": []}
    x0, a, b, r2, sigma = fit(pts)
    last = pts[-1][0]
    start = max(last, date.today())
    xs = [(p[0] - x0).days for p in pts]
    mx = sum(xs) / len(xs)
    sxx = sum((x - mx) ** 2 for x in xs) or 1.0
    out = []
    for h in range(1, horizon + 1):
        d = start + timedelta(days=h)
        x = (d - x0).days
        yhat = a + b * x
        # prediction interval half-width (z ~ 1.645 for ~90%)
        se = sigma * math.sqrt(1 + 1.0 / len(xs) + (x - mx) ** 2 / sxx)
        out.append({"date": d.isoformat(), "value": round(max(yhat, 0.0), 3),
                    "low": round(max(yhat - 1.645 * se, 0.0), 3), "high": round(yhat + 1.645 * se, 3)})
    return {"status": "ok", "n": len(pts), "slope_per_day": round(b, 4), "r2": round(r2, 3),
            "residual_sd": round(sigma, 3), "points": out}


def main():
    payload = json.load(sys.stdin)
    horizon = int(payload.get("horizon", 7))
    result = {name: forecast(s, horizon) for name, s in payload.get("series", {}).items()}
    json.dump({"method": "OLS linear trend with ~90%% prediction interval (Python %d.%d)" % sys.version_info[:2],
               "horizon_days": horizon, "forecasts": result}, sys.stdout)


if __name__ == "__main__":
    main()
