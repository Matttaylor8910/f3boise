"""Create Boise PAX in the F3 Nation database. Dry run unless --apply.

Rule (agreed 2026-12-20):
  email already in Nation   -> link, never create
  posted at least once      -> create, home region = region he posted in most
                               (every man on a backblast has to exist in Nation
                               for the history to carry over whole; a visitor
                               who already has an account under another email
                               ends up with a second one)
  never posted              -> skip
  bot / retired account     -> never

Safe to rerun: each man is looked up by email before he is created, Nation
allows one user per email, and every result lands in data/nation-ids.json
(slack id -> Nation user id) as it happens.

  python3 users.py            # plan only, writes data/users-plan.csv
  python3 users.py --apply    # create the "create" group
  python3 users.py --refresh  # re-download the roster and backblasts first
"""
import collections, csv, os, re, sys, time, urllib.parse, urllib.request

from nation import DATA, REGIONS, call, get, load, name_key, save

SCRAPER = 'https://f3-scraper-rs.fly.dev'
NOT_A_MAN = re.compile(
    r'deactivat|decommission|\bold\b|calendar|onedrive|sharepoint|channel tools|commz|\bbot\b|zoom|google|slack|\bRC\b', re.I)
AO_ALIASES = {'gem': 'thegem', 'coop': 'thecoop', 'emmettgemisland': 'otbemmettgemisland'}


def refresh():
    import json
    for name, path in (('boise_pax.json', '/pax/all'), ('boise_bb.json', '/back_blasts/all'), ('boise_dd.json', '/double_downs/all')):
        save(name, json.load(urllib.request.urlopen(SCRAPER + path, timeout=120)))
    status, body = get('/org', {'orgTypes': 'ao', 'parentOrgIds': list(REGIONS), 'pageSize': 100, 'statuses': ['active', 'inactive']})
    if status == 200:
        save('nation_aos.json', body['orgs'])


def lookup(email, cache):
    """The Nation user holding this email, or None. Cached in data/email_lookup.json."""
    if email not in cache or cache[email].get('status') != 200:
        status, body = get('/user/email/' + urllib.parse.quote(email, safe='@'))
        cache[email] = {'status': status, 'user': body.get('user') if status == 200 else None,
                        'err': None if status == 200 else str(body)[:200]}
        time.sleep(0.05)
    return cache[email]['user']


def build_plan(cache):
    pax = load('boise_pax.json')
    blasts = load('boise_bb.json') + load('boise_dd.json')
    aos = {}
    for ao in sorted(load('nation_aos.json'), key=lambda a: a['isActive']):  # active wins a shared name
        aos[name_key(ao['name'])] = ao
    by_id = {p['id']: name_key(p['name']) for p in pax}
    spelled = {k: by_id[sid] for k, sid in load('name-aliases.json', {}).items() if sid in by_id}  # old spelling -> roster name
    posts, last, regions = collections.Counter(), {}, collections.defaultdict(collections.Counter)
    for b in blasts:
        key = name_key(b['ao'])
        ao = aos.get(AO_ALIASES.get(key, key))
        for man in {spelled.get(name_key(n), name_key(n)) for n in b['pax'] + b['qs']}:
            posts[man] += 1
            last[man] = max(last.get(man, ''), b['date'])
            if ao:
                regions[man][ao['parentId']] += 1
    plan = []
    for p in pax:
        email = (p.get('email') or '').strip().lower()
        key = name_key(p['name'])
        user = lookup(email, cache) if email else None
        home = regions[key].most_common(1)[0][0] if regions[key] else None
        if user:
            action = 'link'
        elif NOT_A_MAN.search(p['name']):
            action = 'never'
        elif posts[key] > 0:
            action = 'create'
        else:
            action = 'skip'
        plan.append({'action': action, 'slackId': p['id'], 'f3Name': p['name'].strip(), 'email': email,
                     'posts': posts[key], 'lastPost': last.get(key, ''), 'homeRegionId': home or '',
                     'homeRegion': REGIONS.get(home, ''), 'nationUserId': user['id'] if user else '',
                     'nationF3Name': (user or {}).get('f3Name') or ''})
    return plan


def main():
    if '--refresh' in sys.argv:
        refresh()
    cache = load('email_lookup.json', {})
    plan = build_plan(cache)
    save('email_lookup.json', cache)
    plan.sort(key=lambda r: (r['action'], -r['posts']))
    with open(os.path.join(DATA, 'users-plan.csv'), 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=list(plan[0]))
        w.writeheader()
        w.writerows(plan)
    counts = collections.Counter(r['action'] for r in plan)
    print('plan:', dict(counts))
    create = [r for r in plan if r['action'] == 'create']
    print('create by home region:', dict(collections.Counter(r['homeRegion'] or 'none' for r in create)))

    ids = load('nation-ids.json', {})
    for r in plan:
        if r['action'] == 'link':
            ids[r['slackId']] = r['nationUserId']
    if '--apply' not in sys.argv:
        save('nation-ids.json', ids)
        print(f"dry run: would create {len(create)} users. Plan is in data/users-plan.csv")
        return

    made = failed = streak = 0
    for r in create:
        if r['slackId'] in ids:
            continue
        cache.pop(r['email'], None)  # someone may have created him since the plan was built
        user = lookup(r['email'], cache)
        if not user:
            body = {'f3Name': r['f3Name'], 'email': r['email'], 'roles': []}
            if r['homeRegionId']:
                body['homeRegionId'] = r['homeRegionId']
            status, res = call('POST', '/user', body)
            if status != 200 or not isinstance(res, dict) or not res.get('id'):
                failed += 1
                streak += 1
                print('FAILED', r['f3Name'], status, str(res)[:200])
                if streak >= 5:
                    print('5 failures in a row, stopping')
                    break
                continue
            streak = 0
            user = res
            cache[r['email']] = {'status': 200, 'user': {'id': user['id'], 'f3Name': r['f3Name']}, 'err': None}
            made += 1
            time.sleep(0.1)
        ids[r['slackId']] = user['id']
        save('nation-ids.json', ids)
    save('email_lookup.json', cache)
    print(f'created {made}, failed {failed}, linked in total {len(ids)}')


if __name__ == '__main__':
    main()
