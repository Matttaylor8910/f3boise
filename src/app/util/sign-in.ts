import {Router} from '@angular/router';

/**
 * Send someone to the app's one front door, the phone sign-in page, and
 * bring him back to where he was once he is in.
 */
export function goToSignIn(
    router: Router, options: {replace?: boolean} = {}): Promise<boolean> {
  const url = router.url;
  return router.navigate(['/sign-in'], {
    queryParams: url.startsWith('/sign-in') ? {} : {next: url},
    // A page that is only for men who are in passes `replace`, so closing
    // the sign-in page goes back past it instead of bouncing off it
    replaceUrl: options.replace,
  });
}
