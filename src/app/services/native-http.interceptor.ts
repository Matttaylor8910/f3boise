import {HttpErrorResponse, HttpEvent, HttpHandler, HttpHeaders, HttpInterceptor, HttpRequest, HttpResponse} from '@angular/common/http';
import {Injectable} from '@angular/core';
import {Capacitor, CapacitorHttp} from '@capacitor/core';
import {from, Observable} from 'rxjs';

/**
 * Servers that only answer pages served from f3boise.com. In the installed
 * app the page comes from inside the app, so they would refuse it.
 */
const NATIVE_HOSTS = new Set(['f3-scraper-rs.fly.dev', 'api.f3nation.com']);

/**
 * In the installed app, sends requests to the stats server through the
 * phone's own networking instead of the web view's, which is not held to a
 * server's list of allowed websites. On the web it does nothing.
 */
@Injectable()
export class NativeHttpInterceptor implements HttpInterceptor {
  intercept(request: HttpRequest<unknown>, next: HttpHandler):
      Observable<HttpEvent<unknown>> {
    if (!Capacitor.isNativePlatform() || !this.isNativeHost(request.url)) {
      return next.handle(request);
    }
    return from(this.send(request));
  }

  private isNativeHost(url: string): boolean {
    try {
      return NATIVE_HOSTS.has(new URL(url, location.href).hostname);
    } catch {
      return false;
    }
  }

  private async send(request: HttpRequest<unknown>):
      Promise<HttpResponse<unknown>> {
    const headers: Record<string, string> = {};
    for (const name of request.headers.keys()) {
      headers[name] = request.headers.get(name) ?? '';
    }
    if (request.body != null && !request.headers.has('Content-Type')) {
      headers['Content-Type'] = 'application/json';
    }
    const params: Record<string, string[]> = {};
    for (const key of request.params.keys()) {
      params[key] = request.params.getAll(key) ?? [];
    }

    let answer;
    try {
      answer = await CapacitorHttp.request({
        url: request.url,
        method: request.method,
        headers,
        params,
        data: request.body ?? undefined,
        // text and JSON are both worked out below, as HttpClient would
        responseType: 'text',
      });
    } catch (error) {
      // status 0 is how HttpClient reports "couldn't reach it"
      throw new HttpErrorResponse({error, status: 0, url: request.url});
    }

    let body: unknown = answer.data;
    if (request.responseType === 'json' && typeof body === 'string') {
      try {
        body = body === '' ? null : JSON.parse(body);
      } catch {
        // not JSON after all; leave the text for the caller's error
      }
    }
    const response = {
      status: answer.status,
      url: answer.url || request.url,
      headers: new HttpHeaders(answer.headers),
    };
    if (answer.status < 200 || answer.status >= 300) {
      throw new HttpErrorResponse({...response, error: body});
    }
    return new HttpResponse({...response, body});
  }
}
