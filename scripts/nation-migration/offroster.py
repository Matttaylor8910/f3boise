"""Create Nation users for men who are on Boise backblasts but not in Slack.

They have no email, and Nation requires one, so each gets <f3name>@f3boise.com
(agreed 2026-12-20). Dry run unless --apply.

  alias   an old or suffixed spelling of a man who is on the roster -> use his account
  review  might be a roster man misspelled, or is a visitor / not clearly a name -> a person decides
  drop    not a person
  create  everyone else

Safe to rerun: an address is looked up before it is created, and results land
in data/offroster-ids.json (name key -> Nation user id) and
data/name-aliases.json (name key -> roster Slack id).
"""
import collections, csv, difflib, os, re, sys, time, urllib.parse

import json

from nation import DATA, HERE, REGIONS, call, get, load, name_key, save

DOMAIN = 'f3boise.com'
AO_ALIASES = {'gem': 'thegem', 'coop': 'thecoop', 'emmettgemisland': 'otbemmettgemisland'}
RETIRED = re.compile(r'\b(old|decommissioned|deactivated)\b|formerly known as.*', re.I)
VISITOR = re.compile(r'\bDR\b|downrange| - |\(', re.I)
NOT_SURE = {'dantethedog', 'christopher', 'chrisvandercotpivot', 'todofromkc'}
NOT_A_MAN = {'', '67', 'thosewhostoodaroundwatchingme'}


def build_plan():
    decided = json.load(open(os.path.join(HERE, 'decisions.json')))
    by_exact_name = {}
    pax = load('boise_pax.json')
    blasts = load('boise_bb.json') + load('boise_dd.json')
    roster = {}
    for p in pax:
        by_exact_name[name_key(p['name'])] = p
        roster.setdefault(name_key(p['name']), p)
        roster.setdefault(name_key(re.split(r' - | \(', p['name'])[0]), p)
    aos = {}
    for ao in sorted(load('nation_aos.json'), key=lambda a: a['isActive']):
        aos[name_key(ao['name'])] = ao
    exact = {name_key(p['name']) for p in pax}
    posts, raw, last, regions = collections.Counter(), {}, {}, collections.defaultdict(collections.Counter)
    for b in blasts:
        key = name_key(b['ao'])
        ao = aos.get(AO_ALIASES.get(key, key))
        for n in set(b['pax'] + b['qs']):
            k = name_key(n)
            if k in exact:
                continue
            posts[k] += 1
            raw[k] = n.strip()
            last[k] = max(last.get(k, ''), b['date'])
            if ao:
                regions[k][ao['parentId']] += 1
    plan = []
    for k, n in posts.most_common():
        name = raw[k]
        stripped = name_key(RETIRED.sub('', re.sub(r'[()\-]', ' ', name)))
        close = difflib.get_close_matches(k, list(roster), n=1, cutoff=0.86)
        match, action, link, same = None, 'create', '', ''
        f3_name = (name.title() if name.islower() else name).lstrip('@')
        if k in decided['alias']:
            action, match = 'alias', by_exact_name[name_key(decided['alias'][k])]
        elif k in decided['same_as']:
            action, same = 'same_as', decided['same_as'][k]
        elif k in decided['link']:
            action, link = 'link', decided['link'][k]
        elif k in decided['create']:
            f3_name = decided['create'][k]
        elif k in decided['drop'] or k in NOT_A_MAN:
            action = 'drop'
        elif k in roster or (stripped != k and stripped in roster):
            action, match = 'alias', roster.get(k) or roster[stripped]
        elif close:
            action, match = 'review', roster[close[0]]
        elif VISITOR.search(name) or RETIRED.search(name) or len(k) < 3 or k in NOT_SURE:
            action = 'review'
        home = regions[k].most_common(1)[0][0] if regions[k] else None
        plan.append({'action': action, 'key': k, 'name': name, 'f3Name': f3_name,
                     'posts': n, 'lastPost': last[k], 'homeRegionId': home or '', 'homeRegion': REGIONS.get(home, ''),
                     'email': f'{name_key(f3_name)}@{DOMAIN}' if action == 'create' else '',
                     'nationUserId': link, 'sameAs': same,
                     'rosterMatch': match['name'] if match else '', 'rosterSlackId': match['id'] if match else ''})
    return plan


def main():
    plan = build_plan()
    with open(os.path.join(DATA, 'offroster-plan.csv'), 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=list(plan[0]))
        w.writeheader()
        w.writerows(plan)
    for action in ('create', 'alias', 'same_as', 'link', 'review', 'drop'):
        rows = [r for r in plan if r['action'] == action]
        print(f"{action:7} {len(rows):4} names, {sum(r['posts'] for r in rows):5} attendance entries")
    save('name-aliases.json', {r['key']: r['rosterSlackId'] for r in plan if r['action'] == 'alias'})
    if '--apply' not in sys.argv:
        print('dry run: plan is in data/offroster-plan.csv')
        return
    ids = load('offroster-ids.json', {})
    made = failed = streak = 0
    taken = []
    for r in plan:
        if r['action'] != 'create' or r['key'] in ids:
            continue
        status, body = get('/user/email/' + urllib.parse.quote(r['email'], safe='@'))
        if status == 200 and body.get('user'):
            taken.append(r['email'])  # someone real already holds this address; don't borrow him
            continue
        payload = {'f3Name': r['f3Name'], 'email': r['email'], 'roles': []}
        if r['homeRegionId']:
            payload['homeRegionId'] = r['homeRegionId']
        status, res = call('POST', '/user', payload)
        if status != 200 or not isinstance(res, dict) or not res.get('id'):
            failed += 1
            streak += 1
            print('FAILED', r['name'], status, str(res)[:200])
            if streak >= 5:
                print('5 failures in a row, stopping')
                break
            continue
        streak = 0
        made += 1
        ids[r['key']] = res['id']
        save('offroster-ids.json', ids)
        time.sleep(0.1)
    for r in plan:
        if r['action'] == 'link':
            status, body = get(f"/user/id/{r['nationUserId']}")
            if status == 200:
                ids[r['key']] = int(r['nationUserId'])
            else:
                print('LINK FAILED', r['name'], status)
        elif r['action'] == 'same_as' and r['sameAs'] in ids:
            ids[r['key']] = ids[r['sameAs']]
    save('offroster-ids.json', ids)
    print(f'created {made}, failed {failed}, address already taken {taken}, on file {len(ids)}')


if __name__ == '__main__':
    main()
