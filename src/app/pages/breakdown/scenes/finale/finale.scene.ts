import {AfterViewInit, Component, ElementRef, NgZone, OnInit, ViewChild} from '@angular/core';

import {ease, formatDate, ordinal, reducedMotion, tween} from '../motion';
import {BreakdownScene} from '../scene';

/** One number in the card's table, with what it counts. */
interface CardStat {
  value: string;
  label: string;
}

/** What the share button last did, said briefly over the card. */
interface Toast {
  text: string;
  ok: boolean;
}

/** The card's height for a width of 1: near enough a trading card's. */
const RATIO = 1.45;
/** The widest the card is drawn on screen, in CSS pixels. */
const MAX_WIDTH = 440;
/** The shared picture's width in pixels, however big the card is on screen. */
const EXPORT_WIDTH = 1080;
/** When the card has been dealt and turned over, in ms: the payoff starts. */
const FACE_UP_MS = 1350;

const INK = '246, 242, 234';
const EMBER = '255, 122, 61';
const CONFETTI = ['#ff7a3d', '#ffb347', '#f2c14e', '#d9481c', '#f6f2ea'];

/**
 * The finale: his whole year on one card he can keep and share, and the
 * story's last words.
 *
 * The card is dealt face down, turns over, and its sunrise fills in: a
 * half ring of one ray for every day of the year, lit in the AO's colour on
 * the mornings he posted, so no two men's cards look alike.
 *
 * The card is what gets shared, as a picture made by html2canvas, so it is
 * built inside what that can paint: solid colours and plain gradients, no
 * photos, every size a multiple of `--c` (1% of the card's width, set here
 * in pixels), and its artwork drawn on a canvas at the picture's density.
 * Everything that moves (the deal, the flip, the sheen, the tilt) is on the
 * wrappers around the card, and the picture is taken of a copy with none of
 * them.
 */
@Component({
  selector: 'app-bb-finale',
  templateUrl: './finale.scene.html',
  styleUrls: ['./finale.scene.scss'],
})
export class FinaleScene extends BreakdownScene implements OnInit,
                                                         AfterViewInit {
  @ViewChild('slot', {static: true})
  private readonly slot!: ElementRef<HTMLElement>;
  @ViewChild('rig', {static: true})
  private readonly rig!: ElementRef<HTMLElement>;
  @ViewChild('tilt', {static: true})
  private readonly tilt!: ElementRef<HTMLElement>;
  @ViewChild('card', {static: true})
  private readonly card!: ElementRef<HTMLElement>;
  @ViewChild('nameBox', {static: true})
  private readonly nameBox!: ElementRef<HTMLElement>;
  @ViewChild('nameText', {static: true})
  private readonly nameText!: ElementRef<HTMLElement>;
  @ViewChild('meta', {static: true})
  private readonly meta!: ElementRef<HTMLElement>;
  @ViewChild('fan', {static: true})
  private readonly fan!: ElementRef<HTMLCanvasElement>;
  @ViewChild('confetti', {static: true})
  private readonly confettiCanvas!: ElementRef<HTMLCanvasElement>;

  /** His other headline numbers: the ones that aren't zero. */
  stats: CardStat[] = [];
  posts = '';
  postsLabel = 'Posts';
  /** Fewer digits leave room for a bigger number inside the sunrise. */
  postsDigits = 1;
  bestie: string|null = null;
  /** A rookie's first post ("Nov 14"): the day the card's story starts. */
  debut: string|null = null;
  /** "Rookie card", or which year of his this was. */
  badge: string|null = null;
  rookie = false;
  /** The card read out as one sentence. */
  summary = '';

  busy = false;
  toast: Toast|null = null;

  private fileName = 'f3-boise.png';
  /** 1% of the card's width, in pixels. */
  private unit = 0;
  /** How much of the sunrise has filled in, 0 to 1. */
  private progress = 0;
  private stopSweep?: () => void;
  /** The picture of the card, once made (or while it is being made). */
  private picture: Promise<Blob>|null = null;
  private gone = false;
  private toastTimer?: ReturnType<typeof setTimeout>;

  constructor(
      private readonly host: ElementRef<HTMLElement>,
      private readonly zone: NgZone,
  ) {
    super();
  }

  ngOnInit(): void {
    const {totals, streak, trophies, crew, pax, year} = this.data;
    const count = (n: number) => n.toLocaleString('en-US');

    this.posts = count(totals.posts);
    this.postsDigits = String(totals.posts).length;
    this.postsLabel = totals.posts === 1 ? 'Post' : 'Posts';

    const stats: CardStat[] = [];
    const add = (n: number, one: string, many: string) => {
      if (n > 0) stats.push({value: count(n), label: n === 1 ? one : many});
    };
    const earned = trophies.filter(trophy => trophy.earned).length;
    add(totals.qs, 'Q', 'Qs');
    add(totals.hours, 'Hour', 'Hours');
    add(totals.aos, 'AO', 'AOs');
    add(totals.paxMet, 'PAX met', 'PAX met');
    // one week in a row isn't a streak
    if (streak.weeks > 1) add(streak.weeks, 'Week streak', 'Week streak');
    add(earned, 'Trophy', 'Trophies');
    this.stats = stats;

    this.bestie = crew.bestieClear && crew.bestie ? crew.bestie.displayName :
                                                    null;
    this.rookie = this.data.isFirstYear;
    this.debut = this.rookie && this.data.firstPostEver ?
        formatDate(this.data.firstPostEver, 'short') || null :
        null;
    this.badge = this.rookie ?
        'Rookie card' :
        this.data.yearsIn > 1 ? `${ordinal(this.data.yearsIn)} year` : null;

    const slug = pax.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
                     .replace(/^-+|-+$/g, '');
    this.fileName = `f3-boise-${year}-${slug || 'pax'}.png`;

    this.summary = [
      `${pax.displayName}'s ${year}`,
      `${this.posts} ${this.postsLabel.toLowerCase()}`,
      ...stats.map(stat => `${stat.value} ${stat.label}`),
      `home AO ${this.data.home.name}`,
      ...(this.bestie ? [`bestie ${this.bestie}`] : []),
    ].join(', ');
  }

  ngAfterViewInit(): void {
    this.cleanup(() => {
      this.gone = true;
      clearTimeout(this.toastTimer);
    });

    this.layout();
    // The name is fitted to the card by measuring it, which is only right
    // once its typeface has arrived
    void document.fonts?.ready.then(() => {
      if (!this.gone) this.layout(true);
    });

    this.zone.runOutsideAngular(() => {
      if (typeof ResizeObserver === 'function') {
        const observer = new ResizeObserver(() => this.layout());
        observer.observe(this.host.nativeElement);
        this.cleanup(() => observer.disconnect());
      }
      this.followPointer();
    });

    // Face up: the sunrise fills in from January, and the confetti goes
    this.stopSweep = tween(1700, progress => {
      this.progress = progress;
      this.drawFan();
    }, {delay: FACE_UP_MS, ease: ease.inOutCubic});
    this.cleanup(() => this.stopSweep?.());
    void this.celebrate();

    // Have the picture ready before he asks: a share sheet only opens
    // straight after a tap, with no time to make one first
    this.later(() => void this.image().catch(() => undefined), 5200);
  }

  /** Share the card as a picture, or save it where sharing isn't offered. */
  async share(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.say(null);
    let blob: Blob;
    try {
      blob = await this.image();
    } catch (e) {
      console.error('Beatdown Breakdown: the card would not render', e);
      this.busy = false;
      this.say({text: 'Couldn\'t make the image', ok: false});
      return;
    }
    if (this.gone) return;

    const file = new File([blob], this.fileName, {type: 'image/png'});
    const canShare = typeof navigator.share === 'function' &&
        !!navigator.canShare?.({files: [file]});
    // The picture is made: whatever the share sheet does from here, the
    // button is his again
    this.busy = false;
    if (canShare) {
      try {
        await navigator.share({files: [file]});
        return;
      } catch (e) {
        // He closed the share sheet: that's an answer, not a failure.
        // Anything else, and he gets the file instead.
        if ((e as {name?: string} | null)?.name === 'AbortError') return;
      }
      if (this.gone) return;
    }
    this.download(blob);
    this.say({text: 'Saved', ok: true});
  }

  // -------------------------------------------------------------------
  // Laying the card out
  // -------------------------------------------------------------------

  /**
   * Size the card to the room there is, in whole pixels: everything on it
   * is a multiple of its width, so it is the same card at any size.
   */
  private layout(force = false): void {
    const host = this.host.nativeElement;
    const slot = this.slot.nativeElement;
    host.classList.remove('is-tight');
    // Not room for the full width: give up the heading for it
    if (slot.clientHeight < slot.clientWidth * RATIO) {
      host.classList.add('is-tight');
    }
    const width = Math.floor(Math.min(
        slot.clientWidth, slot.clientHeight / RATIO, MAX_WIDTH));
    if (width <= 0) return;
    const unit = width / 100;
    if (unit === this.unit && !force) return;
    this.unit = unit;
    this.picture = null;

    const height = Math.round(width * RATIO);
    const rig = this.rig.nativeElement;
    rig.style.width = `${width}px`;
    rig.style.height = `${height}px`;
    rig.style.setProperty('--c', `${unit}px`);
    const card = this.card.nativeElement;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    // on the card itself too: its copy for the picture stands alone
    card.style.setProperty('--c', `${unit}px`);

    this.fitName();
    this.fitMeta();
    this.sizeFan();
    this.drawFan();
  }

  /** His name as big as the card's width allows, on one line if it can. */
  private fitName(): void {
    const box = this.nameBox.nativeElement;
    const text = this.nameText.nativeElement;
    const max = 21 * this.unit;
    const min = 11.5 * this.unit;
    box.classList.remove('name--wrap');
    box.style.fontSize = `${max}px`;
    const room = box.clientWidth;
    const wide = text.offsetWidth;
    if (!room || !wide) return;
    let size = Math.min(max, max * room / wide);
    if (size < min && /\s/.test(text.textContent?.trim() ?? '')) {
      // A long name of several words reads better on two lines
      box.classList.add('name--wrap');
      size = min;
      box.style.fontSize = `${size}px`;
      for (let i = 0; i < 12 && text.offsetWidth > room; i++) {
        size *= 0.94;
        box.style.fontSize = `${size}px`;
      }
      return;
    }
    box.style.fontSize = `${Math.floor(size * 10) / 10}px`;
  }

  /**
   * The line under his name on one row, whole: long names get smaller
   * type, and past that the first post gives up its place. (Nothing is
   * left to an ellipsis: the picture can't draw one.)
   */
  private fitMeta(): void {
    const meta = this.meta.nativeElement;
    meta.classList.remove('meta--brief', 'meta--squeezed');
    const room = meta.clientWidth;
    if (!room) return;
    const fit = (smallest: number) => {
      let scale = 1;
      meta.style.setProperty('--m', '1');
      for (let i = 0; i < 4 && meta.scrollWidth > room; i++) {
        scale = Math.max(smallest, scale * room / meta.scrollWidth * 0.985);
        meta.style.setProperty('--m', scale.toFixed(3));
        if (scale === smallest) break;
      }
      return meta.scrollWidth <= room;
    };
    if (fit(0.84)) return;
    meta.classList.add('meta--brief');
    if (fit(0.7)) return;
    // Still too long: the AO's name is cut short
    meta.classList.add('meta--squeezed');
  }

  // -------------------------------------------------------------------
  // The sunrise: his year as a half ring of 365 rays
  // -------------------------------------------------------------------

  /**
   * The canvas is drawn at the shared picture's density (not the screen's),
   * so the picture gets it pixel for pixel.
   */
  private sizeFan(): void {
    const canvas = this.fan.nativeElement;
    const density = Math.max(
        EXPORT_WIDTH / (this.unit * 100), window.devicePixelRatio || 1);
    canvas.width = Math.round(canvas.offsetWidth * density);
    canvas.height = Math.round(canvas.offsetHeight * density);
  }

  private drawFan(): void {
    const canvas = this.fan.nativeElement;
    const ctx = canvas.getContext('2d');
    const c = this.unit;
    if (!ctx || !c || !canvas.offsetWidth) return;
    const k = canvas.width / canvas.offsetWidth;
    const w = canvas.offsetWidth;
    const h = canvas.offsetHeight;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const days = this.data.days;
    const n = days.length;
    const cx = w / 2;
    const cy = h - 0.5 * c;
    const outer = Math.min(w / 2, cy) - 0.2 * c;
    const inner = outer * 0.725;
    const rayEnd = outer - 3 * c;
    const p = this.progress;

    // The sun itself: a glow behind his number, brighter as the rays come
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, inner);
    const heat = 0.2 + 0.2 * p;
    glow.addColorStop(0, `rgba(${EMBER}, ${heat})`);
    glow.addColorStop(0.55, `rgba(${EMBER}, ${heat * 0.32})`);
    glow.addColorStop(1, `rgba(${EMBER}, 0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, inner, Math.PI, 0);
    ctx.closePath();
    ctx.fill();

    // The horizon
    ctx.strokeStyle = `rgba(${INK}, 0.3)`;
    ctx.lineWidth = Math.max(1 / k, 0.22 * c);
    ctx.beginPath();
    ctx.moveTo(cx - outer, cy);
    ctx.lineTo(cx + outer, cy);
    ctx.stroke();

    // January rises on the left and December sets on the right
    const slot = Math.PI * (inner + rayEnd) / 2 / n;
    const posts = this.data.totals.posts;
    // A man with a handful of posts gets them as proper sunbeams
    const sparse = Math.min(Math.max((70 - posts) / 60, 0), 1);
    const rayWidth = slot * (0.74 + 1.7 * sparse);
    const lead = 16;
    const head = p * (n + lead);

    const ray = (i: number, from: number, to: number) => {
      const angle = Math.PI * (1 - (i + 0.5) / n);
      const dx = Math.cos(angle);
      const dy = -Math.sin(angle);
      ctx.beginPath();
      ctx.moveTo(cx + dx * from, cy + dy * from);
      ctx.lineTo(cx + dx * to, cy + dy * to);
      ctx.stroke();
      return {dx, dy};
    };

    // Every day of the year gets a tick, and each month a longer one inside
    ctx.lineCap = 'butt';
    ctx.lineWidth = slot * 0.6;
    for (let i = 0; i < n; i++) {
      const day = days[i];
      if (day.color) continue;
      ctx.strokeStyle = `rgba(${INK}, ${day.future ? 0.09 : 0.22})`;
      ray(i, inner, inner + 1.5 * c);
    }
    ctx.strokeStyle = `rgba(${INK}, 0.34)`;
    ctx.lineWidth = Math.max(1 / k, 0.2 * c);
    for (let i = 0; i < n; i++) {
      if (i > 0 && days[i].month !== days[i - 1].month) {
        ray(i - 0.5, inner - 2.4 * c, inner - 0.9 * c);
      }
    }

    // The mornings he posted, in the AO's colour; a Q carries a spark
    ctx.lineCap = sparse > 0 ? 'round' : 'butt';
    ctx.lineWidth = rayWidth;
    for (let i = 0; i < n; i++) {
      const day = days[i];
      if (!day.color) continue;
      const grown = ease.outCubic(Math.min(Math.max((head - i) / lead, 0), 1));
      if (grown <= 0) {
        ctx.strokeStyle = `rgba(${INK}, 0.22)`;
        ctx.lineWidth = slot * 0.6;
        ctx.lineCap = 'butt';
        ray(i, inner, inner + 1.5 * c);
        ctx.lineCap = sparse > 0 ? 'round' : 'butt';
        ctx.lineWidth = rayWidth;
        continue;
      }
      if (sparse > 0) {
        ctx.shadowColor = day.color;
        ctx.shadowBlur = 2.6 * c * k * sparse;
      }
      ctx.strokeStyle = day.color;
      const {dx, dy} = ray(i, inner, inner + (rayEnd - inner) * grown);
      ctx.shadowBlur = 0;
      if (day.q && grown >= 1) {
        ctx.fillStyle = `rgb(${INK})`;
        ctx.beginPath();
        ctx.arc(
            cx + dx * (rayEnd + 1.7 * c), cy + dy * (rayEnd + 1.7 * c),
            Math.max(0.42 * c, rayWidth * 0.55), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /** Jump to the finished card: a picture of it shouldn't be half drawn. */
  private settle(): void {
    if (this.progress >= 1) return;
    this.stopSweep?.();
    this.progress = 1;
    this.drawFan();
  }

  // -------------------------------------------------------------------
  // The moving parts around the card
  // -------------------------------------------------------------------

  /** One burst from behind the card as it turns face up. */
  private async celebrate(): Promise<void> {
    if (reducedMotion()) return;
    const started = performance.now();
    let confetti: typeof import('canvas-confetti');
    try {
      // canvas-confetti is a CJS module: take the callable either way
      const mod: any = await import('canvas-confetti');
      confetti = (mod.default ?? mod) as typeof import('canvas-confetti');
    } catch (e) {
      return;
    }
    if (this.gone) return;
    const wait = FACE_UP_MS + 120 - (performance.now() - started);
    this.later(() => {
      const canvas = this.confettiCanvas.nativeElement;
      const box = canvas.getBoundingClientRect();
      const slot = this.slot.nativeElement.getBoundingClientRect();
      if (!box.height) return;
      const fire = confetti.create(canvas, {resize: true, useWorker: false});
      this.cleanup(() => fire.reset());
      const origin = {
        x: 0.5,
        y: (slot.top + slot.height * 0.42 - box.top) / box.height,
      };
      const shared = {
        origin,
        colors: CONFETTI,
        spread: 62,
        startVelocity: Math.min(46, box.height / 17),
        gravity: 1.05,
        ticks: 210,
        scalar: 0.95,
        disableForReducedMotion: true,
      };
      this.zone.runOutsideAngular(() => {
        void fire({...shared, particleCount: 46, angle: 62});
        void fire({...shared, particleCount: 46, angle: 118});
        void fire({
          ...shared,
          particleCount: 26,
          angle: 90,
          spread: 100,
          startVelocity: shared.startVelocity * 0.62,
        });
      });
    }, Math.max(wait, 0));
  }

  /** Under a mouse, the card leans a little toward the pointer. */
  private followPointer(): void {
    if (reducedMotion()) return;
    const rig = this.rig.nativeElement;
    const tilt = this.tilt.nativeElement;
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      const box = rig.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const x = (event.clientX - box.left) / box.width - 0.5;
      const y = (event.clientY - box.top) / box.height - 0.5;
      tilt.style.transform =
          `rotateY(${(x * 9).toFixed(2)}deg) rotateX(${(-y * 7).toFixed(2)}deg)`;
    };
    const leave = () => tilt.style.transform = '';
    rig.addEventListener('pointermove', move);
    rig.addEventListener('pointerleave', leave);
    this.cleanup(() => {
      rig.removeEventListener('pointermove', move);
      rig.removeEventListener('pointerleave', leave);
    });
  }

  private say(toast: Toast|null): void {
    clearTimeout(this.toastTimer);
    this.toast = toast;
    if (toast) {
      this.toastTimer = setTimeout(() => this.toast = null, 3600);
    }
  }

  // -------------------------------------------------------------------
  // The picture
  // -------------------------------------------------------------------

  /** The card as a PNG, made once and kept until the card changes size. */
  private image(): Promise<Blob> {
    if (!this.picture) {
      const making = this.render();
      this.picture = making;
      making.catch(() => {
        if (this.picture === making) this.picture = null;
      });
    }
    return this.picture;
  }

  private async render(): Promise<Blob> {
    this.settle();
    await document.fonts?.ready;
    const html2canvas = (await import('html2canvas')).default;
    const card = this.card.nativeElement;
    const width = card.offsetWidth;
    if (!width) throw new Error('the card has no size');

    const canvas = await html2canvas(card, {
      backgroundColor: null,
      scale: EXPORT_WIDTH / width,
      logging: false,
      // html2canvas copies the whole document to draw from; all it needs
      // is the card, the way down to it, and the styles
      ignoreElements: element => {
        if (element === card || element.contains(card) ||
            card.contains(element)) {
          return false;
        }
        if (element.tagName === 'HEAD' || document.head.contains(element)) {
          return false;
        }
        // inside a component's shadow tree (ion-content): its slot is the
        // way down to the card
        return element.getRootNode() === document;
      },
      // Stand the copy on its own at the corner of an empty page: nothing
      // around it turning it over or tilting it
      onclone: async (copy, cardCopy) => {
        const style = cardCopy.style;
        style.position = 'absolute';
        style.left = '0';
        style.top = '0';
        style.margin = '0';
        style.transform = 'none';
        style.animation = 'none';
        const body = copy.body;
        body.appendChild(cardCopy);
        for (const child of Array.from(body.children)) {
          if (child !== cardCopy) child.remove();
        }
        body.style.cssText =
            'position: static; margin: 0; overflow: visible; transform: none; background: transparent;';
        try {
          await Promise.all([
            copy.fonts.load('700 20px "Barlow Condensed"'),
            copy.fonts.load('600 20px "Barlow Condensed"'),
            copy.fonts.load('600 20px Inter'),
            copy.fonts.load('700 20px Inter'),
          ]);
        } catch (e) {
          // drawn in the fallback face, then
        }
      },
    });

    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
          blob => blob ? resolve(blob) : reject(new Error('empty picture')),
          'image/png');
    });
  }

  private download(blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = this.fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
