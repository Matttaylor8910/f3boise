import {AfterViewInit, Component, ElementRef, EventEmitter, Input, OnDestroy, OnInit, Output, ViewChild} from '@angular/core';
import {AuthService} from 'src/app/services/auth.service';
import {formatNational, phoneErrorMessage, rememberedPhone, rememberPhone, toE164} from 'src/app/util/phone';

/** How long the invisible security check gets before it counts as hung. */
const RECAPTCHA_STALL_MS = 10_000;
/** Invisible attempts before the visible checkbox is offered. */
const INVISIBLE_TRIES = 2;
/** Seconds before another code can be asked for. */
const RESEND_WAIT_S = 45;
const CODE_LENGTH = 6;

/**
 * Prove a phone number: type it, get a text, type the code. Either signs in
 * with it or adds it to the signed-in account, then emits `verified`.
 */
@Component({
  selector: 'app-phone-verify',
  templateUrl: './phone-verify.component.html',
  styleUrls: ['./phone-verify.component.scss'],
})
export class PhoneVerifyComponent implements OnInit, AfterViewInit, OnDestroy {
  /** Sign in with the number, or link it to the signed-in account. */
  @Input() mode: 'signin'|'link' = 'signin';
  /**
   * The last two digits of the number we expect, when we know the PAX has
   * one on his account: shown so he knows which of his numbers to type.
   */
  @Input() endsWith = '';
  /**
   * Text the code straight away when this device remembers a number that
   * fits, instead of waiting for a tap on a form that is already filled in.
   */
  @Input() autoSend = false;
  /** The number is proven and the sign-in or link has gone through. */
  @Output() readonly verified = new EventEmitter<void>();

  @ViewChild('recaptcha', {static: true})
  private readonly recaptcha!: ElementRef<HTMLElement>;
  @ViewChild('codeInput') private readonly codeInput?: ElementRef<HTMLElement>;

  step: 'phone'|'code' = 'phone';
  national = '';
  code = '';
  busy = false;
  error = '';
  /** Seconds until a new code can be sent. */
  wait = 0;
  /** The invisible check stalled, so the "I'm not a robot" box is showing. */
  check = false;

  /** Bumped to abandon whatever send is in flight. */
  private attempt = 0;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly auth: AuthService) {}

  ngOnInit(): void {
    if (this.mode !== 'signin') return;
    // The number this device signed in with last time, unless we know the
    // PAX's number ends differently
    const remembered = rememberedPhone();
    if (remembered.startsWith('+1') && remembered.endsWith(this.endsWith)) {
      this.national = formatNational(remembered.slice(2));
    }
  }

  ngAfterViewInit(): void {
    if (this.autoSend && this.e164) setTimeout(() => void this.send());
  }

  ngOnDestroy(): void {
    this.attempt++;
    clearInterval(this.timer);
    this.auth.clearPhoneVerifier();
  }

  get e164(): string|null {
    return toE164(this.national);
  }

  get codeComplete(): boolean {
    return this.code.length === CODE_LENGTH;
  }

  /** Formats as he types, writing back so stray characters never show. */
  onPhone(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.national = input.value = formatNational(input.value);
  }

  onCode(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.code = input.value =
        input.value.replace(/\D/g, '').slice(0, CODE_LENGTH);
    // nothing left to type: don't make him reach for the button
    if (this.codeComplete) void this.verify();
  }

  async send(): Promise<void> {
    const phone = this.e164;
    if (!phone || this.busy) return;
    this.busy = true;
    this.error = '';
    const attempt = ++this.attempt;
    const host = this.recaptcha.nativeElement;
    try {
      if (this.check) {
        await this.auth.sendPhoneCode(phone, host, true);
      } else {
        // The check is invisible: nearly everyone just gets the text. It
        // can hang silently in some mobile browsers though. Try it again
        // unseen first; only if it hangs twice, offer the checkbox he can
        // tick himself rather than spin forever.
        const start = () => {
          const attempted = this.auth.sendPhoneCode(phone, host);
          attempted.catch(() => undefined);
          return attempted;
        };
        let sending = start();
        let stalls = 0;
        let stalled = false;
        while (!stalled) {
          const timedOut = await Promise.race([
            sending.then(() => false),
            new Promise<boolean>(
                resolve => setTimeout(() => resolve(true), RECAPTCHA_STALL_MS)),
          ]);
          if (attempt !== this.attempt) return;
          if (!timedOut) break;
          // Google sometimes asks for a picture puzzle. That is him being
          // slow, not the check hanging: leave it on screen.
          if (this.auth.phoneChallengeShowing()) continue;
          if (++stalls < INVISIBLE_TRIES) {
            sending = start();
          } else {
            stalled = true;
          }
        }
        if (stalled) {
          this.check = true;
          await this.auth.sendPhoneCode(phone, host, true);
        }
      }
      if (attempt !== this.attempt) return;
      this.check = false;
      this.code = '';
      this.step = 'code';
      this.startTimer();
      setTimeout(() => this.codeInput?.nativeElement.focus());
    } catch (e) {
      if (attempt !== this.attempt) return;
      console.error(e);
      this.error = phoneErrorMessage(e);
    } finally {
      if (attempt === this.attempt) this.busy = false;
    }
  }

  async verify(): Promise<void> {
    if (this.busy || !this.codeComplete) return;
    this.busy = true;
    this.error = '';
    try {
      if (this.mode === 'link') {
        await this.auth.linkPhoneWithCode(this.code);
      } else {
        await this.auth.signInWithPhoneCode(this.code);
      }
      clearInterval(this.timer);
      if (this.e164) rememberPhone(this.e164);
      this.verified.emit();
    } catch (e) {
      console.error(e);
      this.error = phoneErrorMessage(e);
      this.code = '';
      this.busy = false;
    }
  }

  /** Back to the number, abandoning any send in flight. */
  edit(): void {
    this.attempt++;
    this.busy = false;
    this.check = false;
    this.step = 'phone';
    this.error = '';
    clearInterval(this.timer);
  }

  private startTimer(): void {
    clearInterval(this.timer);
    this.wait = RESEND_WAIT_S;
    this.timer = setInterval(() => {
      this.wait = Math.max(0, this.wait - 1);
      if (!this.wait) clearInterval(this.timer);
    }, 1000);
  }
}
