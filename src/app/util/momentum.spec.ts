import {Backblast, BBType} from 'types';

import {computeMomentum, findBigEvents, niceAxis, pctChange} from './momentum';

const TODAY = new Date(2026, 11, 8);  // Dec 8, so yesterday is Dec 7

function bb(
    date: string, ao: string, pax: string[], qs = [pax[0]],
    title: string|null = null): Backblast {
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
    title,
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

describe('big events', () => {
  const crowd = (size: number) =>
      Array.from({length: size}, (_, index) => `pax${index}`);
  /** `ao` meets every Saturday for 16 weeks up to Dec 5 2026, `size` strong. */
  const saturdays = (ao: string, size: number, skip = '') => {
    const days: Backblast[] = [];
    for (let week = 0; week < 16; week++) {
      const date = new Date(Date.UTC(2026, 11, 5) - week * 7 * 86400000)
                       .toISOString()
                       .slice(0, 10);
      if (date !== skip) days.push(bb(date, ao, crowd(size)));
    }
    return days;
  };
  const converged = '2026-11-14';
  const data = [
    ...saturdays('Gem', 6, converged),
    ...saturdays('Coop', 5, converged),
    bb(converged, 'Gem', crowd(40), ['pax0'], 'Settlers Convergence'),
  ];

  it('finds a beatdown far above its AO\'s ordinary day', () => {
    const events = findBigEvents(data);
    expect(events.length).toBe(1);
    expect(events[0].count).toBe(40);
    expect(events[0].title).toBe('Settlers Convergence');
  });

  it('leaves a good morning alone, unless the title names an event', () => {
    const good = [...saturdays('Gem', 6, converged), bb(converged, 'Gem', crowd(14))];
    expect(findBigEvents(good).length).toBe(0);
    const named = [
      ...saturdays('Gem', 6, converged),
      bb(converged, 'Gem', crowd(14), ['pax0'], 'Flag plant!'),
    ];
    expect(findBigEvents(named).length).toBe(1);
  });

  it('needs enough ordinary days to judge by', () => {
    const young = [bb('2026-11-07', 'Gem', crowd(5)), bb(converged, 'Gem', crowd(40))];
    expect(findBigEvents(young).length).toBe(0);
  });

  const momentum = computeMomentum(data, {windowWeeks: 4, today: TODAY});

  it('counts the event as an ordinary day for its AO', () => {
    // four Saturdays in the window, the convergence one of them
    const gem = momentum.aos.find(row => row.ao === 'Gem')!;
    expect(gem.now.posts).toBe(24);
    expect(gem.now.bds).toBe(4);
  });

  it('gives the AOs that closed for it their day back', () => {
    const coop = momentum.aos.find(row => row.ao === 'Coop')!;
    expect(coop.now.posts).toBe(20);
    expect(coop.now.posts).toBe(coop.before.posts);
  });

  it('keeps the crowd out of the totals and names the event', () => {
    expect(momentum.now.posts).toBe(44);
    expect(momentum.now.avg).toBe(5.5);
    expect(momentum.events.map(event => event.date)).toEqual([converged]);
    const week = momentum.weeks.find(point => point.events.length > 0)!;
    expect(week.start <= converged && converged <= week.end).toBeTrue();
    expect(week.posts).toBe(11);
  });

  it('sees a convergence at another AO through everyAo', () => {
    const coopOnly = computeMomentum(
        data.filter(row => row.ao === 'Coop'),
        {windowWeeks: 4, today: TODAY, everyAo: data});
    expect(coopOnly.now.posts).toBe(20);
    expect(coopOnly.events.length).toBe(0);
  });

  it('never fills in a day an AO does not usually meet', () => {
    const weekdays = [
      ...saturdays('Gem', 6, converged),
      bb(converged, 'Gem', crowd(40)),
      bb('2026-11-16', 'Rise', crowd(4)),
      bb('2026-11-23', 'Rise', crowd(4)),
      bb('2026-11-30', 'Rise', crowd(4)),
    ];
    const rise = computeMomentum(weekdays, {windowWeeks: 4, today: TODAY})
                     .aos.find(row => row.ao === 'Rise')!;
    expect(rise.now.posts).toBe(12);
  });
});
