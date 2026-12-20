"""Minimal F3 Nation API client for the Boise migration scripts.

The key comes from NATION_API_KEY, falling back to the one the web app still
carries until it is rotated behind a Cloud Function.
"""
import json, os, re, time, urllib.error, urllib.parse, urllib.request

BASE = 'https://api.f3nation.com/v1'
REGIONS = {49583: 'City of Trees', 45177: 'Settlers', 45176: 'High Desert', 50162: 'Canyon'}
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, 'data')


def _token():
    key = os.environ.get('NATION_API_KEY')
    if key:
        return key
    src = open(os.path.join(HERE, '../../src/app/services/f3-api.service.ts')).read()
    return re.search(r"const token = '([^']+)'", src).group(1)


def call(method, path, body=None, params=None):
    """Returns (status, parsed body). Retries 429s; never raises on an HTTP error."""
    url = BASE + path + ('?' + urllib.parse.urlencode(params, doseq=True) if params else '')
    data = json.dumps(body).encode() if body is not None else None
    headers = {'Authorization': 'Bearer ' + _token(), 'client': 'f3boise', 'Content-Type': 'application/json'}
    for attempt in range(5):
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                text = r.read().decode()
                return r.status, (json.loads(text) if text else None)
        except urllib.error.HTTPError as e:
            if e.code == 429:
                time.sleep(2 * (attempt + 1))
                continue
            return e.code, e.read().decode()[:600]
    return 429, 'rate limited'


def get(path, params=None):
    return call('GET', path, params=params)


def load(name, default=None):
    path = os.path.join(DATA, name)
    return json.load(open(path)) if os.path.exists(path) else default


def save(name, value):
    os.makedirs(DATA, exist_ok=True)
    tmp = os.path.join(DATA, name + '.tmp')
    json.dump(value, open(tmp, 'w'), indent=1)
    os.replace(tmp, os.path.join(DATA, name))


def name_key(name):
    """"Mr. Feeny", "mr-feeny" and "MrFeeny" are one man."""
    return re.sub(r'[^a-z0-9]', '', (name or '').lower())
