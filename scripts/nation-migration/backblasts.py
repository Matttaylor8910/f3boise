"""Save Boise backblasts onto F3 Nation events. Dry run unless --apply.

A backblast goes onto the Nation event for its AO and day. Nation only holds
dated events from 2025-26 on, so for most of the history the event is created
first, linked to the AO's recurring series for that weekday when there is one.

Safe to rerun: a save replaces the event's backblast and its attendance as a
whole, the Boise id is stamped on the event's meta (and looked for before
anything is created), and data/backblast-ledger.json maps Boise backblast id
-> Nation event id.

  python3 backblasts.py --only <boise id>            # show the payload
  python3 backblasts.py --only <boise id> --apply    # save it and read it back
"""
import datetime, json, re, sys, urllib.request

from nation import call, get, load, name_key, save

SCRAPER = 'https://f3-scraper-rs.fly.dev'


RETIRED = re.compile(r'\b(old|decommissioned|deactivated)\b', re.I)


def nation_ids_by_name():
    """F3 name (as a backblast spells it) -> Nation user id, via the Slack roster."""
    ids = load('nation-ids.json', {})
    by_name = dict(load('offroster-ids.json', {}))  # men with no Slack account
    for key, slack_id in load('name-aliases.json', {}).items():  # old spellings of roster men
        if slack_id in ids:
            by_name[key] = ids[slack_id]
    roster = load('boise_pax.json')
    for p in roster:
        if p['id'] in ids:
            by_name[name_key(p['name'])] = ids[p['id']]
    # a retired Slack account ("Decommissioned Peaches", "Telemundo - Old") is the same man as his current one
    for p in roster:
        key = name_key(p['name'])
        if key not in by_name and RETIRED.search(p['name']):
            current = name_key(RETIRED.sub('', p['name']))
            if current in by_name:
                by_name[key] = by_name[current]
    return by_name


def series_for(ao, date):
    """The AO's recurring series for that weekday, or failing that any of its series."""
    weekday = datetime.date.fromisoformat(date).strftime('%A').lower()
    mine = [e for e in load('nation_events.json') if any(p['parentId'] == ao['id'] for p in e.get('parents', []))]
    same_day = [e for e in mine if e['dayOfWeek'] == weekday]
    return (same_day[0] if same_day else None), (mine[0] if mine else None)


def pick_event(bb, ao, ledger):
    """(event, None) to save onto, or (None, body) for an event to create first."""
    events = find_event(ao, bb['date'])
    for e in events:
        if (e.get('meta') or {}).get('f3boise_bb_id') == bb['id'] or e['id'] == ledger.get(bb['id']):
            return e, None
    free = [e for e in events if not (e.get('meta') or {}).get('f3boise_bb_id') and e.get('isActive', True)]
    if len(free) == 1:
        return free[0], None
    if len(free) > 1:
        raise SystemExit(f"{len(free)} open Nation events for {ao['name']} on {bb['date']}; pick one by hand")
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
    if types:
        body['eventTypeIds'] = types
    return None, body


def find_event(ao, date):
    status, body = get('/event-instance', {'aoOrgId': ao['id'], 'startDate': date, 'startDateTo': date, 'pageSize': 10})
    if status != 200:
        raise SystemExit(f'event lookup failed: {status} {body}')
    return next(v for v in body.values() if isinstance(v, list))


def build(bb, users, aos, ledger, apply):
    ao = aos.get(load('ao-map.json', {}).get(bb['ao']))
    if not ao:
        return None, f"no Nation AO for {bb['ao']}; run aos.py"
    event, to_create = pick_event(bb, ao, ledger)
    if to_create:
        print('CREATE ', json.dumps(to_create))
        if not apply:
            event = {'id': None, 'name': ao['name'], 'meta': to_create['meta']}
        else:
            status, res = call('POST', '/event-instance', to_create)
            if status != 200 or not isinstance(res, dict) or not res.get('id'):
                return None, f'could not create the event: {status} {res}'
            event = res
            ledger[bb['id']] = event['id']
            save('backblast-ledger.json', ledger)
            print('CREATED', event['id'])
    names = list(dict.fromkeys(name_key(n) for n in bb['qs'] + bb['pax']))
    missing = [n for n in names if n not in users]
    qs = [users[name_key(n)] for n in bb['qs'] if name_key(n) in users]
    if not qs:
        return None, 'the Q is not in Nation'
    everyone = [users[n] for n in names if n in users]
    meta = dict(event.get('meta') or {})
    meta.update({'source': 'f3boise_import', 'f3boise_bb_id': bb['id'], 'f3boise_bb_type': bb['bb_type']})
    if missing:
        meta['f3boise_unmatched_pax'] = missing
    payload = {
        'eventInstanceId': event['id'],
        'orgId': ao['id'],
        'startDate': bb['date'],
        'name': (bb.get('title') or '').strip() or event['name'],
        'backblast': bb.get('moleskine') or bb.get('title') or '',
        'backblastRich': [],
        'backblastTs': None,
        'paxCount': len(set(names) | {name_key(n) for n in bb.get('fngs') or []}),
        'fngCount': len(bb.get('fngs') or []),
        'meta': meta,
        'qUserId': qs[0],
        'coQUserIds': qs[1:],
        'paxUserIds': [u for u in everyone if u not in qs],
    }
    return payload, None


def main():
    if '--only' not in sys.argv:
        raise SystemExit(__doc__)
    bb_id = sys.argv[sys.argv.index('--only') + 1]
    bb = json.load(urllib.request.urlopen(f'{SCRAPER}/back_blasts/single/{bb_id}', timeout=60))
    aos = {ao['id']: ao for ao in load('nation_aos.json')}
    ledger = load('backblast-ledger.json', {})
    payload, problem = build(bb, nation_ids_by_name(), aos, ledger, '--apply' in sys.argv)
    if problem:
        raise SystemExit(f'cannot import {bb_id}: {problem}')
    print('BOISE  ', bb['date'], bb['ao'], '| Q', bb['qs'], '| PAX', bb['pax'], '| FNGs', bb['fngs'])
    print('PAYLOAD', json.dumps({**payload, 'backblast': payload['backblast'][:80] + '…'}, indent=1))
    if '--apply' not in sys.argv:
        print('dry run: nothing saved')
        return
    status, res = call('POST', '/event-instance/backblast', payload)
    print('SAVE   ', status, json.dumps(res)[:300] if not isinstance(res, str) else res)
    if status != 200:
        raise SystemExit(1)
    ledger[bb_id] = payload['eventInstanceId']
    save('backblast-ledger.json', ledger)
    status, event = get(f"/event-instance/id/{payload['eventInstanceId']}")
    status2, att = get(f"/attendance/event-instance/{payload['eventInstanceId']}", {'isPlanned': 'false'})
    e = event.get('eventInstance', event) if isinstance(event, dict) else event
    print('READ   ', status, json.dumps({k: (v[:80] if isinstance(v, str) else v) for k, v in e.items()
                                         if k in ('id', 'name', 'startDate', 'startTime', 'seriesId', 'locationId', 'backblast', 'paxCount', 'fngCount', 'meta', 'orgId', 'isActive')}, indent=1) if isinstance(e, dict) else e)
    rows = att.get('attendance', []) if isinstance(att, dict) else att
    print('ATTEND ', status2, [(r['user']['f3Name'], r['attendanceType'], 'planned' if r['isPlanned'] else 'actual') for r in rows] if isinstance(rows, list) else rows)


if __name__ == '__main__':
    main()
