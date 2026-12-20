"""Set the missing Q on one Boise backblast in Stinger's backend.

  python3 stinger_fix.py <n>            # show what would be sent for the nth entry of q-overrides.json (1-based)
  python3 stinger_fix.py <n> --apply    # send it

The only write path is POST /back_blasts/from-external: it overwrites the
backblast for that AO, date and type with what is sent, then POSTS IT TO THE
AO'S SLACK CHANNEL as the Q. So this does one at a time; delete the Slack
post before running the next.
"""
import collections, json, os, sys, urllib.request

from nation import HERE, load, name_key

SCRAPER = 'https://f3-scraper-rs.fly.dev'
AO_NAME = {'Coop': 'ao-coop', 'BlackDiamond': 'ao-black-diamond', 'Bellagio': 'ao-bellagio', 'Rebel': 'ao-rebel', 'Gem': 'ao-gem'}


def fetch(bb_id):
    return json.load(urllib.request.urlopen(f'{SCRAPER}/back_blasts/single/{bb_id}', timeout=60))


def main():
    overrides = json.load(open(os.path.join(HERE, 'q-overrides.json')))
    bb_id = list(overrides)[int(sys.argv[1]) - 1]
    bb = fetch(bb_id)
    rows = load('boise_bb.json')
    same = [r for r in rows if r['ao'] == bb['ao'] and r['date'] == bb['date'] and r['bb_type'] == bb['bb_type']]
    if len(same) != 1 or bb['bb_type'] != 'BackBlast':
        raise SystemExit(f'not a single plain backblast for that AO and day ({len(same)}); not safe to overwrite')
    by_name = collections.defaultdict(list)
    for p in load('boise_pax.json'):
        by_name[p['name'].strip().lower()].append(p['id'])
    slack = lambda n: by_name[n.strip().lower()][0] if len(by_name[n.strip().lower()]) == 1 else None
    qs = overrides[bb_id]['qs']
    # a Q with no Slack account: the backend stores an id it doesn't know as the name itself
    q_ids = list(qs) if overrides[bb_id].get('stinger_q_as_name') else [slack(q) for q in qs]
    if not all(q_ids):
        raise SystemExit(f'no single Slack id for the Q {qs}')
    fngs = bb.get('fngs') or []
    others = [n for n in bb['pax'] if name_key(n) not in {name_key(q) for q in qs} and n not in fngs]
    body = {'ao_name': AO_NAME[bb['ao']], 'date': bb['date'], 'q_slack_ids': q_ids, 'q_names_without_slack': [],
            'pax_slack_ids': [slack(n) for n in others if slack(n)],
            'pax_names_without_slack': [n for n in others if not slack(n)],
            'fng_names': fngs, 'title': bb.get('title'), 'moleskine': bb.get('moleskine'), 'bb_type': 'backblast'}
    camel = lambda k: k.split('_')[0] + ''.join(w.title() for w in k.split('_')[1:])   # the API takes camelCase
    sent = {camel(k): v for k, v in body.items()}
    print(bb['date'], bb['ao'], repr(bb.get('title')), '| before: qs', bb['qs'], 'pax', len(bb['pax']))
    print('send: Q', qs, q_ids, '| pax with Slack', len(body['pax_slack_ids']), '| without', body['pax_names_without_slack'],
          '| fngs', fngs, '| write-up chars', len(body['moleskine'] or ''))
    if '--apply' not in sys.argv:
        return print('dry run')
    req = urllib.request.Request(f'{SCRAPER}/back_blasts/from-external', json.dumps(sent).encode(),
                                 {'Content-Type': 'application/json'}, method='POST')
    try:
        res = urllib.request.urlopen(req, timeout=90)
        print(res.status, res.read().decode()[:300])
    except urllib.error.HTTPError as e:
        print(e.code, e.read().decode()[:300])
    after = fetch(bb_id)
    print('after: id kept', after['id'] == bb_id, '| qs', after['qs'], '| pax', len(after['pax']),
          '| same men', {name_key(n) for n in after['pax'] + after['qs']} == {name_key(n) for n in bb['pax']},
          '| title same', after.get('title') == bb.get('title'), '| write-up same', after.get('moleskine') == bb.get('moleskine'))


if __name__ == '__main__':
    main()
