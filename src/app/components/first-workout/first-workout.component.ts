import {Component} from '@angular/core';

/**
 * What a man who has never posted wants to know: F3's five principles in
 * plain words, and what to do the first morning.
 */
@Component({
  selector: 'app-first-workout',
  template: `
    <section class="panel first" aria-labelledby="first-workout">
      <h3 id="first-workout">How it works</h3>
      <ul>
        <li>
          <ion-icon name="cash-outline" aria-hidden="true"></ion-icon>
          <div><strong>Always free.</strong> No fees, no membership, nothing to sign up for. Not now and not later.</div>
        </li>
        <li>
          <ion-icon name="people-outline" aria-hidden="true"></ion-icon>
          <div><strong>Open to any man.</strong> Any age, any fitness level. Go at your own pace; nobody gets left behind.</div>
        </li>
        <li>
          <ion-icon name="partly-sunny-outline" aria-hidden="true"></ion-icon>
          <div><strong>Always outdoors.</strong> Rain or shine, hot or cold. It starts on the minute and runs 45 to 60 minutes.</div>
        </li>
        <li>
          <ion-icon name="megaphone-outline" aria-hidden="true"></ion-icon>
          <div><strong>Led by one of the guys.</strong> We take turns leading. No trainers and no certifications.</div>
        </li>
        <li>
          <ion-icon name="ellipse-outline" aria-hidden="true"></ion-icon>
          <div><strong>Ends in a circle of trust.</strong> A couple of minutes together to count off, share names and close it out.</div>
        </li>
      </ul>
      <p class="tip">First time? Get there five minutes early, bring gloves and water, and tell the leader you're new.</p>
    </section>
  `,
  styles: [`
    :host { display: block; }
    .first { gap: 14px; padding: 18px; }
    h3 {
      margin: 0;
      color: var(--text);
      font: 700 22px/1 var(--font-cond);
      letter-spacing: 0.02em;
      text-transform: uppercase;
    }
    ul { display: flex; flex-direction: column; gap: 12px; margin: 0; padding: 0; list-style: none; }
    li { display: flex; gap: 12px; color: var(--muted); font-size: 14px; line-height: 1.45; }
    ion-icon {
      flex: none;
      box-sizing: border-box;
      width: 34px;
      height: 34px;
      padding: 8px;
      border-radius: 10px;
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    strong { color: var(--text); font-weight: 600; }
    .tip {
      margin: 0;
      padding-top: 12px;
      border-top: 1px solid var(--line-soft);
      color: var(--text-2);
      font-size: 14px;
      line-height: 1.45;
    }
  `],
})
export class FirstWorkoutComponent {
}
