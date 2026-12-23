import {AfterViewInit, ChangeDetectorRef, Component, ElementRef, OnInit, ViewChild} from '@angular/core';

import {countUp, formatDate, loop, plural, reducedMotion} from '../motion';
import {BreakdownScene} from '../scene';

import {EmberPile, landingTimes} from './ember-pile';

interface LegendEntry {
  name: string;
  color: string;
  /** How many of the dots are this colour; null to leave the number off. */
  posts: number|null;
}

interface Fact {
  /** The number it counts up to, when it is one. */
  value: number|null;
  /** What to show when it isn't a bare number ("Top 12%"). */
  text: string;
  label: string;
}

const SMALL = ['Zero', 'One', 'Two', 'Three'];

/**
 * The Count: every post of his year drops in as an ember and stacks into a
 * pile, and the number counts up as they land.
 */
@Component({
  selector: 'app-bb-count',
  templateUrl: './count.scene.html',
  styleUrls: ['./count.scene.scss'],
})
export class CountScene extends BreakdownScene implements OnInit,
                                                          AfterViewInit {
  @ViewChild('canvas', {static: true})
  private canvas!: ElementRef<HTMLCanvasElement>;
  @ViewChild('pit', {static: true}) private pit!: ElementRef<HTMLElement>;
  @ViewChild('num', {static: true}) private num!: ElementRef<HTMLElement>;
  @ViewChild('hours') private hoursEl?: ElementRef<HTMLElement>;
  @ViewChild('key', {static: true}) private key!: ElementRef<HTMLElement>;

  /** His posts, as the headline shows them once it has counted up. */
  posts = 0;
  /** "times", or "time" for a man with one. */
  times = 'times';
  /** The headline as one sentence, for a screen reader. */
  headline = '';
  /** The line under it, in three parts: the middle one is the loud one. */
  ledeLead = '';
  ledeLoud = '';
  ledeTail = '';
  time!: Fact;
  standing!: Fact;
  /** The colours worth naming: as many of his top AOs as fit on a line. */
  legend: LegendEntry[] = [];
  /** "+10 more", or nothing. */
  legendMore = '';
  legendLabel = '';
  private legendAll: LegendEntry[] = [];

  /** When the last dot lands, and so when the words come in. */
  private lands = 0;

  constructor(
      private readonly host: ElementRef<HTMLElement>,
      private readonly changes: ChangeDetectorRef) {
    super();
  }

  ngOnInit(): void {
    const {data} = this;
    const {totals} = data;
    const n = this.posts = totals.posts;
    this.times = n === 1 ? 'time' : 'times';
    this.headline = `${n.toLocaleString('en-US')} ${this.times} in ${data.year}`;

    this.writeLede();

    // Under an hour and a half reads better in minutes
    this.time = totals.minutes < 90 ?
        {
          value: totals.minutes,
          text: String(totals.minutes),
          label: `${totals.minutes === 1 ? 'minute' : 'minutes'} in the gloom`,
        } :
        {
          value: totals.hours,
          text: totals.hours.toLocaleString('en-US'),
          label: `${totals.hours === 1 ? 'hour' : 'hours'} in the gloom`,
        };

    const men = totals.rankOf.toLocaleString('en-US');
    if (totals.rank <= 10) {
      this.standing =
          {value: null, text: `No. ${totals.rank}`, label: `of ${men} PAX`};
    } else if (totals.topPercent <= 50) {
      this.standing = {
        value: null,
        text: `Top ${totals.topPercent}%`,
        label: `of ${men} PAX`,
      };
    } else {
      // no ranking a man who is just getting going: he showed up
      this.standing =
          {value: null, text: `1 of ${men}`, label: 'who showed up'};
    }

    const aos = data.aos;
    if (n === 1 && data.posts.length) {
      const only = data.posts[0];
      this.legendAll = [{
        name: `${only.aoName}, ${formatDate(only.date, 'long')}`,
        color: only.color,
        posts: null,
      }];
    } else {
      this.legendAll = aos.slice(0, 3).map(
          ao => ({name: ao.name, color: ao.color, posts: ao.posts}));
    }
    this.showLegend(this.legendAll.length);
    this.legendLabel = 'One ember for every post, coloured by AO: ' +
        aos.slice(0, 3).map(ao => `${ao.name} ${ao.posts}`).join(', ');

    const dots = data.posts.length;
    const landing = landingTimes(dots);
    this.lands = dots ? landing[dots - 1] : 0;
    // the words wait for the last one to land
    this.host.nativeElement.style.setProperty(
        '--count-reveal', `${reducedMotion() ? 0 : this.lands + 260}ms`);
  }

  ngAfterViewInit(): void {
    const num = this.num.nativeElement;
    const total = this.posts;
    const dots = this.data.posts.length;
    const show = (n: number) => num.textContent = n.toLocaleString('en-US');

    const pile = new EmberPile({
      canvas: this.canvas.nativeElement,
      pit: this.pit.nativeElement,
      colors: this.data.posts.map(post => post.color),
      // one dot per post, so the number is just how many have landed; it
      // isn't there at all until the first one has
      onCount: landed => {
        show(landed >= dots ? total : Math.round(landed / dots * total));
        num.classList.add('count-num--on');
      },
      // a man's only one arrives and lands in the same moment
      onLanded: () => num.classList.add(
          dots === 1 ? 'count-num--only' : 'count-num--landed'),
    });
    const still = reducedMotion() || !dots;
    const draw = () => {
      this.fitLegend();
      if (pile.layout() && still) pile.still();
    };

    // (hidden or not, it holds its place, so nothing moves when it shows)
    show(total);
    if (still) num.classList.add('count-num--on', 'count-num--landed');
    draw();
    if (!still) {
      this.cleanup(loop((dt, elapsed) => pile.frame(dt, elapsed)));
    }

    // the pit is whatever room the words leave, so it moves when they do
    if (typeof ResizeObserver === 'function') {
      const watch = new ResizeObserver(draw);
      watch.observe(this.host.nativeElement);
      watch.observe(this.pit.nativeElement);
      this.cleanup(() => watch.disconnect());
    }
    // the legend is measured in whatever font is there: again once it's in
    let here = true;
    this.cleanup(() => here = false);
    const fonts: {ready?: Promise<unknown>}|undefined = (document as any).fonts;
    fonts?.ready?.then(() => here && draw());

    const value = this.time.value;
    if (value !== null && value > 1) {
      this.cleanup(countUp(
          this.hoursEl?.nativeElement, value, 1100,
          {delay: this.lands + 420}));
    }
  }

  /** Name the top `count` AOs, and say how many more there are. */
  private showLegend(count: number): void {
    this.legend = this.legendAll.slice(0, count);
    const more = this.data.aos.length - count;
    this.legendMore =
        this.data.totals.posts > 1 && more > 0 ? `+${more} more` : '';
  }

  /** Drop AOs off the end of the legend until it fits on its one line. */
  private fitLegend(): void {
    const key = this.key.nativeElement;
    let count = this.legendAll.length;
    for (;;) {
      if (count !== this.legend.length) {
        this.showLegend(count);
        this.changes.detectChanges();
      }
      if (count <= 1 || key.scrollWidth <= key.clientWidth + 1) return;
      count--;
    }
  }

  private writeLede(): void {
    const {data} = this;
    const {totals} = data;
    const n = totals.posts;
    const mornings = totals.activeDays;
    const said = (count: number) =>
        SMALL[count] ?? count.toLocaleString('en-US');

    if (n === 1) {
      this.ledeLead = data.isFirstYear ?
          'Welcome to the gloom. ' :
          'One morning you beat the fartsack. ';
      this.ledeLoud = 'Every streak starts with one.';
    } else if (n <= 3 && data.isFirstYear) {
      this.ledeLead = 'Welcome to the gloom. Every streak starts with one, and ';
      this.ledeLoud = `you've got ${said(n).toLowerCase()}`;
      this.ledeTail = '.';
    } else if (n <= 3) {
      this.ledeLoud = `${said(mornings)} ${mornings === 1 ? 'morning' : 'mornings'}`;
      this.ledeTail = ' you beat the fartsack. Every streak starts with one.';
    } else if (data.isFirstYear) {
      this.ledeLead = `That's `;
      this.ledeLoud = plural(mornings, 'morning');
      this.ledeTail =
          ' you beat the fartsack in your first year. Not bad for an FNG.';
    } else if (totals.doubleDays > 0) {
      this.ledeLead = `That's `;
      this.ledeLoud = plural(mornings, 'morning');
      this.ledeTail = ` you beat the fartsack, and ${
          said(totals.doubleDays).toLowerCase()} you went back for seconds.`;
    } else {
      this.ledeLead = `That's `;
      this.ledeLoud = plural(mornings, 'morning');
      this.ledeTail = ' you beat the fartsack.';
    }
  }
}
