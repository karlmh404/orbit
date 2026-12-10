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
    const pointerEvents = [];
    const pointerDiagnostic = document.createElement('p');
    pointerDiagnostic.id = 'pointer-diagnostic';
    document.body.appendChild(pointerDiagnostic);

    for (const type of [
      'mousemove', 'mousedown', 'mouseup', 'click'
    ]) {
      window.addEventListener(type, event => {
        pointerEvents.push(
          type + ':' +
          (event.target.id || event.target.tagName) +
          ':' + Math.round(event.clientX) +
          ',' + Math.round(event.clientY) +
          ':trusted=' + event.isTrusted
        );

        if (pointerEvents.length > 8) {
          pointerEvents.shift();
        }

        pointerDiagnostic.textContent =
          'Pointer trace: ' + pointerEvents.join(' | ');
      }, true);
    }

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
            <button onclick="if(event.isTrusted) this.parentElement.remove()">Reject all</button>
          </div><p>The public bulletin was published on 4 April.</p>`)
        break
      case '/perception':
        response.end(`<!doctype html>
          <html lang="fr">
          <title>Orbit Perception Test</title>
          <header>
            <nav>
              ${Array.from({ length: 60 }, (_, i) =>
                `<a href="/next">Navigation ${i}</a>`
              ).join(' ')}
            </nav>
            <p>${'Unrelated navigation information '.repeat(160)}</p>
          </header>
          <main>
            <h1>Research opportunity</h1>
            <p>The verified opportunity requires Python and machine learning skills.</p>
            ${Array.from({ length: 60 }, (_, i) =>
              `<p><a href="/next">Resource ${i}</a></p>`
            ).join('')}
            <a href="/next">Voir les opportunités disponibles</a>
            <input type="text" value="orbit-private-test-value">
            <button style="display:none">Hidden control</button>
          </main>
          <div role="dialog" aria-modal="true" id="cookie-consent">
            <p>Nous utilisons des cookies.</p>
            <button onclick="document.body.textContent='Unexpected acceptance'">Tout accepter</button>
            <button onclick="this.parentElement.remove()">Tout refuser</button>
          </div>
          </html>`)
        break
      case '/semantic':
        response.end(`<!doctype html>
          <title>Orbit Semantic Fixture</title>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "JobPosting",
                "description": "orbit-metadata-private-sentinel"
              },
              {"@type": "Organization"},
              {"@type": "UnknownCustomType"}
            ]
          }
          </script>
          <header><nav>Navigation</nav></header>
          <main>
            <h1>Semantic fixture heading</h1>
            <button aria-label="Review opportunity">
              Review
            </button>
            <label>Example field
              <input value="orbit-ax-private-sentinel">
            </label>
            <button style="display:none">
              Hidden opportunity
            </button>
          </main>
        `)
        break
      case '/native-input':
        response.end(`<!doctype html>
          <title>Native Input Fixture</title>
          <main style="padding:20px">
            <h1>Native input verification</h1>
            <div style="position:relative;width:240px;height:60px">
              <button id="native-target"
                style="width:220px;height:50px"
                onclick="document.getElementById('native-result').textContent = event.isTrusted ? 'Trusted click verified' : 'Synthetic click detected'">
                Native target
              </button>
              <div id="cover" style="position:absolute;inset:0;background:#ccc"></div>
            </div>

            <button onclick="document.getElementById('cover').remove()">
              Remove cover
            </button>

            <div style="margin-top:100px">
              <button
                onmouseenter="this.textContent='Changed hover target'"
                onclick="document.getElementById('native-result').textContent='Unexpected hover click'">
                Hover sensitive
              </button>
            </div>

            <p id="native-result">Waiting for native click</p>
          </main>
        `)
        break

      case '/native-text':
        response.end(`<!doctype html>
          <meta charset="utf-8">
          <title>Native Text Fixture</title>
          <main>
            <h1>Native text verification</h1>

            <label>Search phrase
              <input id="native-text" type="search"
                value="Previous text">
            </label>

            <label>Redirect focus
              <input id="redirect" type="text"
                onfocus="document.getElementById('other').focus()">
            </label>

            <label>Other field
              <input id="other" type="text">
            </label>

            <label>Read only field
              <input readonly value="Fixed">
            </label>

            <label>Short field
              <input maxlength="3">
            </label>

            <p id="input-status">Waiting for text</p>
            <p id="other-status">Other field untouched</p>

            <script>
              let trustedCount = 0

              document.getElementById('native-text')
                .addEventListener('input', event => {
                  const status =
                    document.getElementById('input-status')

                  if (!event.isTrusted) {
                    status.textContent =
                      'Synthetic text input detected'
                    return
                  }

                  trustedCount++

                  status.textContent =
                    'Trusted text events: ' + trustedCount +
                    ' / Value: ' + event.target.value
                })

              document.getElementById('other')
                .addEventListener('input', () => {
                  document.getElementById(
                    'other-status'
                  ).textContent = 'Unexpected field modified'
                })
            </script>
          </main>
        `)
        break

      case '/nested-scroll':
        response.end(`<!doctype html>
          <meta charset="utf-8">
          <title>Nested Scroll Fixture</title>

          <main>
            <h1>Dynamic results</h1>

            <div id="results"
              style="height:200px;width:340px;overflow:auto;border:1px solid">

              <button id="result-anchor">
                Result anchor
              </button>

              <div style="height:1100px"></div>

              <div id="dynamic-results"></div>
            </div>

            <button id="outside">
              Outside control
            </button>

            <div style="height:1800px"></div>
          </main>

          <script>
            const panel = document.getElementById('results')
            let loaded = false

            panel.addEventListener('scroll', () => {
              if (panel.scrollTop >= 120 && !loaded) {
                loaded = true

                const result = document.createElement('button')
                result.textContent = 'Newly loaded opportunity'

                document.getElementById('dynamic-results')
                  .appendChild(result)
              }
            })
          </script>
        `)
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
