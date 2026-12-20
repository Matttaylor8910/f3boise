"""Import every Boise backblast and double down into F3 Nation, newest first.

  python3 import_all.py                 # dry run: what would happen, no writes
  python3 import_all.py --apply         # do it
  python3 import_all.py --apply --limit 1000   # the next 1000 that aren't done, then stop
  python3 import_all.py --refresh       # re-download Boise's list and Nation's events first
  python3 import_all.py --apply --force # save again even what the ledger says is done

Each backblast lands on the Nation event for its AO and day. Where Nation has
no dated event (most of the history) one is created first, linked to the AO's
series for that weekday when there is one. A man the backblast names who has
no Nation account is left off the attendance and listed in the event's meta;
the PAX count stays what Boise recorded.

Safe to stop and rerun at any point:
  - data/backblast-ledger.json records Boise id -> Nation event id, and
    whether the save finished;
  - every event we write carries the Boise id in its meta, and
    data/instance-index.json (rebuilt from Nation with --refresh) is checked
    before anything is created, so a lost ledger can't duplicate an event;
  - a save replaces the event's backblast and attendance whole.

Progress goes to dashboard/progress.json as it runs; see dashboard/index.html.
"""
import collections, datetime, json, os, sys, threading, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

from backblasts import nation_ids_by_name, series_for
from nation import HERE, REGIONS, call, get, load, name_key, save

SCRAPER = 'https://f3-scraper-rs.fly.dev'
WORKERS = 4
DASH = os.path.join(HERE, 'dashboard')
RUCK_EVENT_TYPE = 3
lock = threading.Lock()


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def refresh():
    print('refreshing Boise list and Nation events…', flush=True)
    for name, path in (('boise_bb.json', '/back_blasts/all'), ('boise_dd.json', '/double_downs/all')):
        save(name, json.load(urllib.request.urlopen(SCRAPER + path, timeout=180)))
    today = datetime.date.today().isoformat()
    index = collections.defaultdict(list)
    for region in REGIONS:
        page = 0
        while True:
            status, body = get('/event-instance', {'regionOrgId': region, 'startDateTo': today, 'pageSize': 100,
                                                   'pageIndex': page, 'statuses': ['active', 'inactive']})
            if status != 200:
                raise SystemExit(f'could not list Nation events: {status} {body}')
            rows = next(v for v in body.values() if isinstance(v, list))
            for e in rows:
                index[f"{e['orgId']}|{e['startDate']}"].append(
                    {'id': e['id'], 'bb': (e.get('meta') or {}).get('f3boise_bb_id'), 'active': e.get('isActive', True),
                     'meta': e.get('meta'), 'name': e.get('name')})
            if len(rows) < 100:
                break
            page += 1
    save('instance-index.json', index)
    print(f'  {sum(len(v) for v in index.values())} Nation events indexed', flush=True)


class Run:
    def __init__(self, apply, force):
        self.apply, self.force = apply, force
        self.users = nation_ids_by_name()
        self.aos = {ao['id']: ao for ao in load('nation_aos.json')}
        self.ao_map = load('ao-map.json')
        self.index = collections.defaultdict(list, load('instance-index.json', {}))
        self.ledger = {k: (v if isinstance(v, dict) else {'event': v, 'done': True})
                       for k, v in load('backblast-ledger.json', {}).items()}
        for bb_id, entry in self.ledger.items():   # anything the ledger knows is claimed, whatever the index says
            for events in self.index.values():
                for e in events:
                    if e['id'] == entry['event']:
                        e['bb'] = bb_id
        self.stats = collections.Counter()
        self.by_year = collections.defaultdict(collections.Counter)
        self.by_ao = collections.defaultdict(collections.Counter)
        self.recent = collections.deque(maxlen=14)
        self.problems = collections.deque(maxlen=40)
        self.unmatched = collections.Counter()
        self.started = time.time()
        self.streak = 0
        self.stop = False
        self.last_flush = 0

    # --- choosing the event -------------------------------------------------
    def pick_event(self, bb, ao):
        """An existing event to save onto, or the body of one to create."""
        events = self.index[f"{ao['id']}|{bb['date']}"]
        for e in events:
            if e['bb'] == bb['id']:
                return e, None
        free = sorted((e for e in events if not e['bb'] and e['active']), key=lambda e: e['id'])
        if free:
            return free[0], None
        series, fallback = series_for(ao, bb['date'])
        like = series or fallback or {}
        body = {'orgId': ao['id'], 'startDate': bb['date'], 'name': ao['name'],
                'meta': {'source': 'f3boise_import', 'f3boise_bb_id': bb['id']}}
        if series:
            body.update(seriesId=series['id'], startTime=series['startTime'], endTime=series['endTime'])
        location = like.get('locationId') or ao.get('defaultLocationId')
        if location:
            body['locationId'] = location
        types = [t['eventTypeId'] for t in like.get('eventTypes', [])]
        if not types and 'ruck' in ao['name'].lower():
            types = [RUCK_EVENT_TYPE]
        if types:
            body['eventTypeIds'] = types
        return None, body

    # --- one backblast ------------------------------------------------------
    def one(self, row):
        ao = self.aos.get(self.ao_map.get(row['ao']))
        if not ao:
            return 'skipped', f"no Nation AO for {row['ao']}"
        names = list(dict.fromkeys(name_key(n) for n in row['qs'] + row['pax']))
        qs = [self.users[name_key(n)] for n in row['qs'] if name_key(n) in self.users]
        if not qs:
            return 'skipped', f"Q has no Nation account ({', '.join(row['qs']) or 'none named'})"
        with lock:
            event, to_create = self.pick_event(row, ao)
            if event:
                event['bb'] = row['id']   # claim it before another worker can
        if not self.apply:
            missing = [n for n in names if n not in self.users]
            for n in missing:
                self.unmatched[n] += 1
            return ('would_create' if to_create else 'would_attach'), None

        try:
            bb = json.load(urllib.request.urlopen(f"{SCRAPER}/back_blasts/single/{row['id']}", timeout=60))
        except Exception as e:  # the list row has everything but the write-up
            bb = row
            self.note(row, f'could not fetch the write-up, saved without it ({type(e).__name__})')
        created = False
        if to_create:
            status, res = call('POST', '/event-instance', to_create)
            if status != 200 or not isinstance(res, dict) or not res.get('id'):
                return 'failed', f'could not create the event: {status} {str(res)[:160]}'
            event = {'id': res['id'], 'bb': row['id'], 'active': True, 'meta': to_create['meta'], 'name': ao['name']}
            created = True
            with lock:
                self.index[f"{ao['id']}|{row['date']}"].append(event)
                self.ledger[row['id']] = {'event': event['id'], 'done': False}
        missing = [n for n in names if n not in self.users]
        everyone = list(dict.fromkeys(self.users[n] for n in names if n in self.users))
        fngs = bb.get('fngs') or []
        meta = dict(event.get('meta') or {})
        meta.update({'source': 'f3boise_import', 'f3boise_bb_id': row['id'], 'f3boise_bb_type': row['bb_type']})
        if missing:
            meta['f3boise_unmatched_pax'] = missing
        qs = list(dict.fromkeys(qs))
        payload = {
            'eventInstanceId': event['id'], 'orgId': ao['id'], 'startDate': row['date'],
            'name': (bb.get('title') or '').strip()[:200] or event.get('name') or ao['name'],
            'backblast': bb.get('moleskine') or bb.get('title') or '', 'backblastRich': [], 'backblastTs': None,
            'paxCount': len(set(names) | {name_key(n) for n in fngs}), 'fngCount': len(fngs), 'meta': meta,
            'qUserId': qs[0], 'coQUserIds': qs[1:], 'paxUserIds': [u for u in everyone if u not in qs],
        }
        status, res = call('POST', '/event-instance/backblast', payload)
        if status != 200:
            return 'failed', f'save refused: {status} {str(res)[:200]}'
        with lock:
            self.ledger[row['id']] = {'event': event['id'], 'done': True}
            for n in missing:
                self.unmatched[n] += 1
        return ('created' if created else 'attached'), None

    # --- bookkeeping --------------------------------------------------------
    def note(self, row, text):
        with lock:
            self.problems.appendleft({'date': row['date'], 'ao': row['ao'], 'title': (row.get('title') or '')[:60], 'why': text})

    def record(self, row, outcome, why):
        with lock:
            self.stats[outcome] += 1
            self.by_year[row['date'][:4]][outcome] += 1
            self.by_ao[row['ao']][outcome] += 1
            if outcome in ('failed', 'skipped'):
                self.problems.appendleft({'date': row['date'], 'ao': row['ao'], 'title': (row.get('title') or '')[:60],
                                          'why': why, 'kind': outcome})
            if outcome == 'failed':
                self.streak += 1
                if self.streak >= 15:
                    self.stop = True
            elif outcome != 'skipped':
                self.streak = 0
                self.recent.appendleft({'date': row['date'], 'ao': row['ao'], 'title': (row.get('title') or '')[:60],
                                        'pax': len(row['pax']), 'how': outcome})
            if time.time() - self.last_flush > 2:
                self.flush()

    def flush(self, state='running'):
        self.last_flush = time.time()
        if self.apply:
            save('backblast-ledger.json', self.ledger)
            save('instance-index.json', self.index)
        done_before = self.done_before
        handled = sum(self.stats.values())
        elapsed = time.time() - self.started
        rate = handled / elapsed if elapsed > 1 else 0
        left = self.total - done_before - handled
        progress = {
            'state': state, 'apply': self.apply, 'updated': datetime.datetime.now().isoformat(timespec='seconds'),
            'total': self.total, 'doneBefore': done_before, 'thisRun': dict(self.stats), 'handled': handled,
            'ratePerMin': round(rate * 60), 'etaMin': round(left / rate / 60) if rate and state == 'running' else None,
            'byYear': {y: dict(c) for y, c in sorted(self.by_year.items())},
            'byAo': {a: dict(c) for a, c in sorted(self.by_ao.items())},
            'yearTotals': self.year_totals, 'aoTotals': self.ao_totals,
            'yearDoneBefore': self.year_done_before, 'aoDoneBefore': self.ao_done_before,
            'recent': list(self.recent), 'problems': list(self.problems),
            'unmatched': self.unmatched.most_common(12), 'unmatchedNames': len(self.unmatched),
        }
        os.makedirs(DASH, exist_ok=True)
        tmp = os.path.join(DASH, 'progress.json.tmp')
        json.dump(progress, open(tmp, 'w'))
        os.replace(tmp, os.path.join(DASH, 'progress.json'))

    # --- the run ------------------------------------------------------------
    def go(self, limit):
        rows = load('boise_bb.json') + load('boise_dd.json')
        # newest first; a day's backblast before its double down, so the regular event goes to the regular workout
        rows.sort(key=lambda r: (r['date'], r['bb_type'] != 'DoubleDown'), reverse=True)
        # backblasts Boise recorded with no Q, and who led them (q-overrides.json)
        overrides = json.load(open(os.path.join(HERE, 'q-overrides.json'))) if os.path.exists(os.path.join(HERE, 'q-overrides.json')) else {}
        for r in rows:
            if not r['qs'] and r['id'] in overrides:
                r['qs'] = overrides[r['id']]['qs']
                r['pax'] = [n for n in r['pax'] if name_key(n) not in {name_key(q) for q in r['qs']}]
        self.total = len(rows)
        finished = {k for k, v in self.ledger.items() if v['done']} if not self.force else set()
        self.done_before = sum(1 for r in rows if r['id'] in finished)
        self.year_totals = dict(collections.Counter(r['date'][:4] for r in rows))
        self.ao_totals = dict(collections.Counter(r['ao'] for r in rows))
        self.year_done_before = dict(collections.Counter(r['date'][:4] for r in rows if r['id'] in finished))
        self.ao_done_before = dict(collections.Counter(r['ao'] for r in rows if r['id'] in finished))
        todo = [r for r in rows if r['id'] not in finished]
        if limit:
            todo = todo[:limit]
        # everything for one AO and day stays with one worker, in order
        groups = collections.OrderedDict()
        for r in todo:
            groups.setdefault((r['ao'], r['date']), []).append(r)

        def work(group):
            for row in group:
                if self.stop:
                    return
                try:
                    outcome, why = self.one(row)
                except Exception as e:
                    outcome, why = 'failed', f'{type(e).__name__}: {e}'
                self.record(row, outcome, why)

        self.flush()
        with ThreadPoolExecutor(WORKERS) as pool:
            list(pool.map(work, groups.values()))
        left = self.total - self.done_before - sum(self.stats[k] for k in ('created', 'attached'))
        self.flush('stopped after repeated failures' if self.stop else ('finished' if not limit or left <= 0 or not self.apply else 'paused'))
        print(f"{'APPLIED' if self.apply else 'DRY RUN'}: {dict(self.stats)} | done before this run {self.done_before} of {self.total}"
              f" | {len(self.unmatched)} names with no account | {round(time.time() - self.started)}s", flush=True)
        if self.stop:
            print('stopped: 15 failures in a row', flush=True)
        for p in list(self.problems)[:8]:
            print('  ', p.get('kind', 'note'), p['date'], p['ao'], '|', p['why'], flush=True)


if __name__ == '__main__':
    if '--refresh' in sys.argv or not load('instance-index.json'):
        refresh()
    Run('--apply' in sys.argv, '--force' in sys.argv).go(int(arg('--limit', 0)))
