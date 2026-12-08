import {Backblast, BBType} from 'types';

import {computeMomentum, niceAxis, pctChange} from './momentum';

const TODAY = new Date(2026, 11, 8);  // Dec 8, so yesterday is Dec 7

function bb(date: string, ao: string, pax: string[], qs = [pax[0]]): Backblast {
  return {
    ao,
    date,
    pax,
    qs,
    id: `${ao}-${date}`,
    bb_type: BBType.BACKBLAST,
    event_times: null,
    fngs: [],
    moleskine: null,
    title: null,
  };
}

describe('computeMomentum', () => {
  const data = [
    bb('2026-12-08', 'Gem', ['a', 'b', 'c']),       // today: left out
    bb('2026-12-07', 'Gem', ['a', 'b', 'c']),       // now, newest week
    bb('2026-12-01', 'Rise', ['a', 'd']),           // now, newest week (d new)
    bb('2026-11-10', 'Gem', ['a', 'b']),            // now, 4th week back
    bb('2026-11-09', 'Gem', ['a']),                 // before
    bb('2026-10-20', 'Coop', ['b', 'e']),           // before
    bb('2025-12-01', 'Gem', ['a', 'b', 'c', 'e']),  // a year ago
    bb('2025-06-01', 'Gem', ['a']),
  ];
  const momentum = computeMomentum(data, {windowWeeks: 4, today: TODAY});

  it('splits posts between the last N weeks and the N before', () => {
    expect(momentum.now.posts).toBe(7);
    expect(momentum.now.bds).toBe(3);
    expect(momentum.now.pax).toBe(4);
    expect(momentum.before.posts).toBe(3);
    expect(momentum.before.pax).toBe(3);
  });

  it('counts a PAX as new in the stretch that holds his first post', () => {
    expect(momentum.now.newPax).toBe(1);     // d
    expect(momentum.before.newPax).toBe(0);  // e first posted in 2025
  });

  it('compares against the same weeks a year ago', () => {
    expect(momentum.lastYear?.posts).toBe(4);
  });

  it('leaves last year out when the history does not reach it', () => {
    const short = computeMomentum(data.slice(0, 6), {windowWeeks: 4, today: TODAY});
    expect(short.lastYear).toBeUndefined();
  });

  it('builds weekly blocks that end yesterday', () => {
    const weeks = momentum.weeks;
    expect(weeks.length).toBe(52);
    expect(weeks[51].end).toBe('2026-12-07');
    expect(weeks[51].start).toBe('2026-12-01');
    expect(weeks[51].posts).toBe(5);
    expect(weeks[48].posts).toBe(2);
  });

  it('ranks AOs by their change in posts', () => {
    expect(momentum.aos.map(ao => ao.ao)).toEqual(['Gem', 'Rise', 'Coop']);
    expect(momentum.aos[0].now.posts - momentum.aos[0].before.posts).toBe(4);
    expect(momentum.aos[1].isNew).toBeTrue();
    expect(momentum.aos[0].spark[25]).toBe(3);
  });

  it('gives each PAX his change in posts', () => {
    const byName = new Map(momentum.pax.map(pax => [pax.name, pax]));
    expect(byName.get('a')?.delta).toBe(2);  // 3 now, 1 before
    expect(byName.get('e')?.delta).toBe(-1);
    expect(byName.get('d')?.isNew).toBeTrue();
    expect(byName.get('a')?.isNew).toBeFalse();
  });

  it('can leave an AO out of the per-AO list but not the totals', () => {
    const skipped = computeMomentum(
        data, {windowWeeks: 4, today: TODAY, skipAo: ao => ao === 'Rise'});
    expect(skipped.aos.map(ao => ao.ao)).toEqual(['Gem', 'Coop']);
    expect(skipped.now.posts).toBe(7);
  });
});

describe('pctChange', () => {
  it('is undefined with nothing to compare against', () => {
    expect(pctChange(5, 0)).toBeUndefined();
    expect(pctChange(15, 10)).toBe(0.5);
  });
});

describe('niceAxis', () => {
  it('rounds up to a round top', () => {
    expect(niceAxis(187)).toEqual({top: 200, ticks: [0, 50, 100, 150, 200]});
    expect(niceAxis(3).ticks).toEqual([0, 1, 2, 3]);
    expect(niceAxis(0).top).toBe(1);
  });
});
