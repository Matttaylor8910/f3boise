import {ChangeDetectorRef, Component, OnInit} from '@angular/core';
import {BreakdownGoal, BreakdownGoalService, GOAL_MAX, GoalKind} from 'src/app/services/breakdown-goal.service';

import {BreakdownScene} from '../scene';

/** One goal he can take with a tap. */
interface Suggestion {
  kind: GoalKind;
  text: string;
  target?: number;
  icon: string;
  /** Where he stands now, under the goal. */
  from: string;
}

/** Round numbers worth aiming a year of posts at. */
const POST_MARKS = [12, 25, 50, 75, 100, 125, 150, 175, 200, 250, 300, 365];
const Q_MARKS = [3, 6, 12, 18, 24, 36, 52];

/**
 * Next year: the year behind him is on a card, and before the goodbye he
 * is asked what the next one is for. Three goals sized from his own
 * numbers, or his own words. It is optional (a tap moves on as it does
 * everywhere) and it is kept for next year's Breakdown to bring back up.
 */
@Component({
  selector: 'app-bb-goal',
  templateUrl: './goal.scene.html',
  styleUrls: ['./goal.scene.scss'],
})
export class GoalScene extends BreakdownScene implements OnInit {
  readonly max = GOAL_MAX;
  nextYear = 0;
  suggestions: Suggestion[] = [];
  /** Which suggestion is picked, if one is. */
  picked: Suggestion|null = null;
  /** What he typed, when he wrote his own. */
  own = '';
  /** The goal as kept, once it is. */
  saved: BreakdownGoal|null = null;
  saving = false;

  constructor(
      private readonly goals: BreakdownGoalService,
      private readonly changes: ChangeDetectorRef,
  ) {
    super();
  }

  ngOnInit(): void {
    const {totals, q, year, pax} = this.data;
    this.nextYear = year + 1;

    const count = (n: number, one: string, many: string) =>
        `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
    // the next round number that is a real step up, not three more posts
    const next = (marks: number[], now: number) =>
        marks.find(mark => mark >= now * 1.1 && mark > now) ??
        Math.ceil((now * 1.1 + 1) / 25) * 25;

    const posts = next(POST_MARKS, totals.posts);
    const qs = next(Q_MARKS, q.count);
    this.suggestions = [
      {
        kind: 'posts',
        target: posts,
        icon: 'barbell',
        text: `Post ${posts} times`,
        from: `${count(totals.posts, 'post', 'posts')} in ${year}`,
      },
      q.count === 0 ?
          {
            kind: 'qs',
            target: 1,
            icon: 'megaphone',
            text: q.firstEver ? 'Get back on the Q' : 'Take my first Q',
            from: q.firstEver ? `No Qs in ${year}` : 'Every Q starts with one',
          } :
          {
            kind: 'qs',
            target: qs,
            icon: 'megaphone',
            text: `Lead ${qs} beatdowns`,
            from: `${count(q.count, 'Q', 'Qs')} in ${year}`,
          },
      {
        kind: 'fng',
        target: 1,
        icon: 'person-add',
        text: 'Bring out an FNG',
        from: 'Somebody brought you',
      },
    ];

    void this.goals.load(this.nextYear, pax.name).then(goal => {
      if (!goal) return;
      this.saved = goal;
      this.changes.markForCheck();
    });
  }

  get ready(): boolean {
    return !!this.picked || this.own.trim().length > 0;
  }

  pick(suggestion: Suggestion): void {
    this.picked = this.picked === suggestion ? null : suggestion;
    if (this.picked) this.own = '';
  }

  /** Typing his own lets go of the suggestion. */
  typed(): void {
    if (this.own.trim()) this.picked = null;
  }

  async save(): Promise<void> {
    if (!this.ready || this.saving) return;
    const goal: BreakdownGoal = this.picked ?
        {
          forYear: this.nextYear,
          paxName: this.data.pax.name,
          text: this.picked.text,
          kind: this.picked.kind,
          target: this.picked.target,
        } :
        {
          forYear: this.nextYear,
          paxName: this.data.pax.name,
          text: this.own.trim(),
          kind: 'own',
        };
    this.saving = true;
    await this.goals.save(goal);
    this.saving = false;
    this.saved = goal;
    this.changes.markForCheck();
  }

  /** Have another go at it. */
  change(): void {
    const was = this.saved;
    this.saved = null;
    this.picked = this.suggestions.find(s => s.text === was?.text) ?? null;
    this.own = this.picked ? '' : was?.text ?? '';
  }
}
