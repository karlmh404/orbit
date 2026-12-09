import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const landing = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Orbit Browser Fixture</title>
<body style="font:18px system-ui;max-width:640px;margin:24px auto;padding:0 12px;min-height:1800px;color:#1c1c22;background:#fff">
  <h1>Orbit Browser Fixture</h1>
  <p>Deterministic local browser controls.</p>
  <p id="environment"></p><p id="session"></p><p id="result" aria-live="polite"></p>
  <p><label>Display name <input id="name" autocomplete="off"></label></p>
  <p><label>Region <select id="region"><option>North</option><option>South</option></select></label></p>
  <p><label>Private field <input type="password" value="hidden-fixture-value"></label></p>
  <p><button id="apply">Apply locally</button> <button id="replace">Replace action</button>
    <button id="rename">Rename action</button> <button id="blocked" disabled>Disabled action</button></p>
  <p><a href="/next">Next page</a> · <a href="/popup" target="_blank">Open popup</a> ·
    <a href="/slow">Slow page</a> · <a href="/login">Website sign-in</a> · <a href="/download">Download sample</a></p>
  <p><a href="/redirect-blocked">Blocked redirect</a>
    <button id="popup-js">Open opener popup</button> <button id="cookie">Set website session</button></p>
  <script>
    const byId = (id) => document.getElementById(id);
    byId('environment').textContent = 'Remote bridge: ' + typeof window.orbit + ' · Node: ' + typeof window.require;
    byId('session').textContent = document.cookie.includes('fixture-session=active') ? 'Website session active' : 'No website session';
    let keyStatus = 'no key event';
    document.addEventListener('keydown', (event) => {
      keyStatus = 'Key ' + event.key + ' on ' + (event.target.id || event.target.tagName) +
        ' at ' + event.target.selectionStart + ' trusted ' + event.isTrusted;
    }, true);
    byId('apply').onclick = () => byId('result').textContent = 'Applied ' + byId('name').value +
      ' / ' + byId('region').value + ' · ' + keyStatus;
    byId('replace').onclick = () => byId('apply').replaceWith(byId('apply').cloneNode(true));
    byId('rename').onclick = () => byId('apply').textContent = 'Different action';
    byId('popup-js').onclick = () => window.open('/popup', 'fixture-popup', 'width=480,height=360');
    window.addEventListener('message', (event) => {
      if (event.origin === location.origin && event.data === 'fixture-popup') byId('result').textContent = 'Popup messaged its opener';
    });
    byId('cookie').onclick = () => {
      document.cookie = 'fixture-session=active; Max-Age=3600; Path=/; SameSite=Lax';
      byId('session').textContent = 'Website session active';
    };
  </script>
</body></html>`

export async function startFixture(port = 0) {
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.setHeader('cache-control', 'no-store')
    switch (path) {
      case '/':
        response.end(landing)
        break
      case '/research':
        response.end(`<!doctype html><title>Public bulletin</title><h1>Public bulletin</h1>
          <div role="dialog" aria-modal="true" id="cookie-dialog">
            <h2>Cookie preferences</h2><p>We use cookies.</p>
            <button onclick="document.body.textContent='Unexpected acceptance'">Accept all</button>
            <button onclick="this.parentElement.remove()">Reject all</button>
          </div><p>The public bulletin was published on 4 April.</p>`)
        break
      case '/next':
        response.end('<!doctype html><title>Fixture Next</title><h1>Fixture Next</h1><a href="/">Return to fixture</a>')
        break
      case '/popup':
        response.end('<!doctype html><title>Fixture Popup</title><h1>Fixture Popup</h1><button onclick="window.close()">Close popup</button><script>window.opener?.postMessage("fixture-popup", location.origin)</script>')
        break
      case '/slow': {
        const timer = setTimeout(() => response.end('<!doctype html><title>Fixture Slow</title><h1>Fixture Slow</h1>'), 6500)
        response.once('close', () => clearTimeout(timer))
        break
      }
      case '/login':
        if (request.headers.authorization === `Basic ${Buffer.from('fixture:orbit').toString('base64')}`) {
          response.end('<!doctype html><title>Fixture Signed In</title><h1>Fixture Signed In</h1>')
        } else {
          response.writeHead(401, { 'www-authenticate': 'Basic realm="Orbit local fixture"' })
          response.end('Fixture sign-in required')
        }
        break
      case '/download':
        response.writeHead(200, {
          'content-disposition': 'attachment; filename="orbit-fixture.txt"',
          'content-type': 'text/plain; charset=utf-8',
        })
        response.end('Orbit deterministic fixture download\n')
        break
      case '/redirect-blocked':
        response.writeHead(302, { location: 'http://127.0.0.1:8787/' })
        response.end()
        break
      default:
        response.writeHead(404).end('Fixture route not found')
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  }) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = await startFixture(Number(process.argv[2] ?? 4179))
  console.log(`Orbit browser fixture: ${fixture.url}`)
}
