"""Line Boise's AOs up with F3 Nation before the backblast import.

1. Any AO with a beatdown in the last two weeks must be active in Nation.
2. Any AO that has backblasts but no Nation AO is created, inactive, under the
   region its men mostly post in (these are closed or travelling AOs).

Dry run unless --apply. Safe to rerun: AOs are matched by name before anything
is created, and data/ao-map.json keeps Boise AO name -> Nation AO id.
"""
import collections, datetime, sys

from nation import REGIONS, call, get, load, name_key, save

WEBSITE = 'https://f3boise.com'
# Boise backblast AO name -> the name its Nation AO goes by
NATION_NAME = {'gem': 'thegem', 'coop': 'thecoop', 'emmettgemisland': 'otbemmettgemisland',
               'otbruckershipcanyon': 'canyonruckership', 'firstf': '1stf'}
DISPLAY = {'BlackOps': 'Black Ops', 'RuckershipWest': 'Ruckership West', 'RuckershipEast': 'Ruckership East', 'FirstF': '1st F'}
NOTE = 'Kept for its backblast history. Imported from f3boise.com.'
# AOs to leave inactive even with recent beatdowns (an inactive AO still takes backblasts)
STAY_INACTIVE = set()


def nation_aos():
    status, body = get('/org', {'orgTypes': 'ao', 'parentOrgIds': list(REGIONS), 'pageSize': 100, 'statuses': ['active', 'inactive']})
    if status != 200:
        raise SystemExit(f'could not list AOs: {status} {body}')
    save('nation_aos.json', body['orgs'])
    by_name = {}
    for ao in sorted(body['orgs'], key=lambda a: (a['isActive'], a['id'])):  # active, then newest, wins a shared name
        by_name[name_key(ao['name'])] = ao
    return by_name


def org_body(ao, **changes):
    keep = ('id', 'parentId', 'defaultLocationId', 'name', 'description', 'isActive', 'logoUrl', 'website', 'email',
            'phone', 'twitter', 'facebook', 'instagram', 'lastAnnualReview', 'meta', 'orgType')
    body = {k: ao.get(k) for k in keep if k in ao}
    for k in ('website', 'twitter', 'facebook', 'instagram'):
        body[k] = body.get(k) or ''
    body.setdefault('phone', None)
    body.update(changes)
    return body


def main():
    apply = '--apply' in sys.argv
    blasts = load('boise_bb.json') + load('boise_dd.json')
    aos = nation_aos()
    find = lambda name: aos.get(NATION_NAME.get(name_key(name), name_key(name)))
    cutoff = (datetime.date.today() - datetime.timedelta(days=14)).isoformat()
    count, recent, last = collections.Counter(), collections.Counter(), {}
    men = collections.defaultdict(collections.Counter)   # man -> region he posts in
    for b in blasts:
        count[b['ao']] += 1
        last[b['ao']] = max(last.get(b['ao'], ''), b['date'])
        if b['date'] >= cutoff:
            recent[b['ao']] += 1
        ao = find(b['ao'])
        if ao:
            for m in {name_key(n) for n in b['pax'] + b['qs']}:
                men[m][ao['parentId']] += 1

    for name in sorted(recent):
        ao = find(name)
        if ao and not ao['isActive'] and name not in STAY_INACTIVE:
            print(f"ACTIVATE {ao['name']} ({ao['id']}): {recent[name]} beatdowns since {cutoff}")
            if apply:
                status, res = call('POST', '/org', org_body(ao, isActive=True))
                print('  ->', status, str(res)[:160])

    for name in sorted(n for n in count if not find(n)):
        votes = collections.Counter()
        for b in blasts:
            if b['ao'] == name:
                for m in {name_key(n) for n in b['pax'] + b['qs']}:
                    if men[m]:
                        votes[men[m].most_common(1)[0][0]] += 1
        parent = votes.most_common(1)[0][0]
        display = DISPLAY.get(name, name)
        print(f"CREATE   {display} (inactive) under {REGIONS[parent]}: {count[name]} backblasts, last {last[name]}; "
              f"men's regions {[(REGIONS[r], n) for r, n in votes.most_common()]}")
        if apply:
            status, res = call('POST', '/org', {
                'parentId': parent, 'name': display, 'description': NOTE, 'isActive': False, 'website': WEBSITE,
                'phone': None, 'twitter': '', 'facebook': '', 'instagram': '', 'orgType': 'ao'})
            print('  ->', status, str(res)[:200])

    aos = nation_aos() if apply else aos
    mapping = {n: (find(n) or {}).get('id') for n in sorted(count)}
    save('ao-map.json', mapping)
    print('unmapped Boise AOs:', [n for n, i in mapping.items() if not i] or 'none')


if __name__ == '__main__':
    main()
