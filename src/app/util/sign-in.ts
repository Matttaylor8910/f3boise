import {Router} from '@angular/router';

/**
 * Send someone to the app's one front door, the phone sign-in page, and
 * bring him back to where he was once he is in.
 */
export function goToSignIn(router: Router): Promise<boolean> {
  const url = router.url;
  return router.navigate(
      ['/sign-in'],
      {queryParams: url.startsWith('/sign-in') ? {} : {next: url}});
}
