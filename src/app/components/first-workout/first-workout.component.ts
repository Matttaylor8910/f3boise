import {Component} from '@angular/core';

/** What a man who has never posted wants to know before his first workout. */
@Component({
  selector: 'app-first-workout',
  template: `
    <section class="panel first" aria-labelledby="first-workout">
      <h3 id="first-workout">Your first workout</h3>
      <ul>
        <li>
          <ion-icon name="cash-outline" aria-hidden="true"></ion-icon>
          <div><strong>It's free.</strong> No sign-up and no membership. Pick one and show up.</div>
        </li>
        <li>
          <ion-icon name="people-outline" aria-hidden="true"></ion-icon>
          <div><strong>Any man, any fitness level.</strong> Nobody gets left behind. Tell the leader it's your first time.</div>
        </li>
        <li>
          <ion-icon name="time-outline" aria-hidden="true"></ion-icon>
          <div><strong>Be five minutes early.</strong> It starts on the minute, outdoors, rain or shine, and runs 45 to 60 minutes.</div>
        </li>
        <li>
          <ion-icon name="water-outline" aria-hidden="true"></ion-icon>
          <div><strong>Bring gloves and water.</strong> Wear what you'd run in.</div>
        </li>
      </ul>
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
  `],
})
export class FirstWorkoutComponent {
}
