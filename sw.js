// Shows end-to-end encrypted images. Requests for /api/attachments/{id} get the sealed file from the
// server and open it here with the data key kept in IndexedDB (src/lib/keyStore.ts), so <img> tags
// (the editor's too) can point to the attachment URL as they are.
// Format (src/lib/crypto.ts, sealImage): version 3 | nonce (12) | AES-GCM(deflate-raw(type length | type | image)).
//
// Also keeps the built app on the device, so it opens without the server (see SHELL).

const ATTACHMENT = /^\/api\/attachments\/[0-9a-f-]{36}$/i;
// Only images the app makes. No SVG: opened on its own, it could run scripts on this site.
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp'];

// The built app's files (index.html, scripts, styles, icons), a hash of their contents, and the app's version and what
// is new in it, written in by the build (web/appShell.ts). null in development, where nothing is kept.
const SHELL = {"version":"2d856fdc8542701f","files":["/Dailog-releases/assets/CalendarDialog-BdSOCWQm.js","/Dailog-releases/assets/TrackingStatsDialog-BCaeoRvF.js","/Dailog-releases/assets/browserLink-oWourLHg.js","/Dailog-releases/assets/caveat-latin-400-normal-D6LQsQ_v.woff2","/Dailog-releases/assets/caveat-latin-700-normal-D8_1Nw6V.woff2","/Dailog-releases/assets/caveat-latin-ext-400-normal-D7hBUiug.woff2","/Dailog-releases/assets/caveat-latin-ext-700-normal-DFbRgDry.woff2","/Dailog-releases/assets/dist-js-2J0RcMrM.js","/Dailog-releases/assets/dist-js-BO8MYeMQ.js","/Dailog-releases/assets/index-D4FdAsT8.css","/Dailog-releases/assets/index-DLhAyXYI.js","/Dailog-releases/assets/inter-cyrillic-ext-wght-normal-BOeWTOD4.woff2","/Dailog-releases/assets/inter-cyrillic-wght-normal-DqGufNeO.woff2","/Dailog-releases/assets/inter-greek-ext-wght-normal-DlzME5K_.woff2","/Dailog-releases/assets/inter-greek-wght-normal-CkhJZR-_.woff2","/Dailog-releases/assets/inter-latin-ext-wght-normal-DO1Apj_S.woff2","/Dailog-releases/assets/inter-latin-wght-normal-Dx4kXJAl.woff2","/Dailog-releases/assets/inter-vietnamese-wght-normal-CBcvBZtf.woff2","/Dailog-releases/assets/peerSyncTest-CuXQjAAD.js","/Dailog-releases/favicon.svg","/Dailog-releases/icons/apple-touch-icon.png","/Dailog-releases/icons/icon-192.png","/Dailog-releases/icons/icon-512.png","/Dailog-releases/icons/icon-maskable-512.png","/Dailog-releases/index.html","/Dailog-releases/manifest.webmanifest"],"app":{"version":"1.13.7","notes":"### Added\r\n- Two buttons beside the search box and in the find bar (Ctrl+F): \"Match case\" (Aa) and \"Whole word\" (ab). Match case finds the text only as written: case, accents and I/İ/ı too (\"Gun\" no longer finds \"Gün\"). Whole word finds it only with no letter or digit right before or after it: an apostrophe ends a word (\"istanbul\" finds \"İstanbul'da\"), but a suffix written on does not (\"kitap\" doesn't find \"kitabı\"). One choice for both boxes, kept on the device: a search result opens with the same matches, and the counts stay the same."}};
const SHELL_CACHE = SHELL && `dailog-shell-${SHELL.version}`;
// The app's page, under the path the app is served at (where this worker is: a Pages build is not at the root).
const INDEX = new URL('index.html', self.registration.scope).pathname;
// Finding a kept file: by its path. A server may mark its files as varying with a request header (`Vary: Origin` from
// `vite preview`, or a proxy): the page's script and styles are asked for with an Origin header the kept copies were
// not, and would not be found without a connection.
const KEPT = { cacheName: SHELL_CACHE, ignoreVary: true };
// Nothing kept yet (the first worker's files still coming): how long opening a page waits for the server.
const PAGE_TIMEOUT = 3000;

// The first worker takes over at once; a newer one waits until the page asks it to (the user chose to update, see
// src/lib/webUpdate.ts), so a page never runs half of one version and half of another.
self.addEventListener('install', (event) => {
    if (!self.registration.active) self.skipWaiting();
    if (SHELL) event.waitUntil(keepShell());
});
self.addEventListener('message', (event) => {
    if (event.data?.type === 'info') event.ports[0]?.postMessage(SHELL?.app ?? null);
    if (event.data?.type === 'update') self.skipWaiting();
});
self.addEventListener('activate', (event) => event.waitUntil(dropOldShells().then(() => self.clients.claim())));

self.addEventListener('fetch', (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    if (ATTACHMENT.test(url.pathname)) {
        // The web app's own requests for the sealed file (backups) pass through.
        if (!request.headers.has('X-Dailog-Sealed')) event.respondWith(openAttachment(request));
        return;
    }
    if (!SHELL || url.pathname.startsWith('/api/')) return;
    if (request.mode === 'navigate') event.respondWith(openPage(request));
    else if (SHELL.files.includes(url.pathname)) event.respondWith(shellFile(request));
});

async function keepShell() {
    const cache = await caches.open(SHELL_CACHE);
    // Past the browser's cache: the files of this build, not ones kept from an earlier one.
    await cache.addAll(SHELL.files.map((file) => new Request(file, { cache: 'reload' })));
}

async function dropOldShells() {
    for (const name of await caches.keys()) {
        if (name.startsWith('dailog-shell-') && name !== SHELL_CACHE) await caches.delete(name);
    }
}

// The copy kept with this worker (a new version comes with a new worker, taken when the user chooses to); from the
// server only when there is none.
async function openPage(request) {
    const kept = await caches.match(INDEX, KEPT);
    if (kept) return kept;
    let response;
    try {
        response = await Promise.race([
            fetch(request),
            new Promise((_, reject) => setTimeout(() => reject(new Error('No answer in time.')), PAGE_TIMEOUT)),
        ]);
    } catch {
        // No connection, or the server is not running.
    }
    if (response && response.status < 500) return response;
    return (await caches.match(INDEX, KEPT)) ?? response ?? Response.error();
}

// The copy kept with this worker: a build that changes a file comes with a new worker (see SHELL).
async function shellFile(request) {
    return (await caches.match(request, KEPT)) ?? fetch(request);
}

// The data key and the signed-in account's local database name, kept by src/lib/keyStore.ts.
function readKeyStore(key) {
    return new Promise((resolve) => {
        const request = indexedDB.open('dailog', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('keys');
        request.onerror = () => resolve(null);
        request.onsuccess = () => {
            const db = request.result;
            const get = db.transaction('keys').objectStore('keys').get(key);
            get.onsuccess = () => resolve(get.result ?? null);
            get.onerror = () => resolve(null);
            db.close();
        };
    });
}

const loadDataKey = () => readKeyStore('dataKey');

// Sealed images kept on this device, in the account's own database (src/lib/localStore.ts): shown without a
// connection once seen. Nothing is kept when that database (or its images store) is not there yet.
async function imageStore(mode, action) {
    const name = await readKeyStore('accountDb');
    if (!name) return undefined;
    return new Promise((resolve) => {
        const request = indexedDB.open(name);
        request.onerror = () => resolve(undefined);
        request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('images')) {
                db.close();
                return resolve(undefined);
            }
            const done = action(db.transaction('images', mode).objectStore('images'));
            done.onsuccess = () => resolve(done.result);
            done.onerror = () => resolve(undefined);
            db.close();
        };
    });
}

async function sealedFile(request) {
    const id = new URL(request.url).pathname.split('/').pop().toLowerCase();
    const kept = await imageStore('readonly', (store) => store.get(id));
    if (kept) return { data: kept };
    let response = await fetch(request);
    if (!response.ok) return { response };
    let data = new Uint8Array(await response.arrayBuffer());
    // Before 1.1.4 the server sent images opened, to be kept for a year; moving to end-to-end encryption
    // replaced them under the same URL. A copy from then is still in the browser's cache: get the sealed
    // file from the server instead, which also replaces the cached copy.
    if (data[0] !== 3) {
        response = await fetch(request.url, { cache: 'reload', credentials: 'same-origin' });
        if (!response.ok) return { response };
        data = new Uint8Array(await response.arrayBuffer());
    }
    if (data[0] === 3) await imageStore('readwrite', (store) => store.put(data, id));
    return { data };
}

async function openAttachment(request) {
    let found;
    try {
        found = await sealedFile(request);
    } catch {
        // No connection and not kept on this device.
        return new Response(null, { status: 503 });
    }
    if (found.response) return found.response;
    const data = found.data;
    const key = await loadDataKey();
    if (!key) return new Response(null, { status: 403 });
    try {
        if (data[0] !== 3) throw new Error(`Unsupported encryption format ${data[0]}.`);
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: data.subarray(1, 13), additionalData: data.subarray(0, 1) },
            key,
            data.subarray(13),
        );
        const stream = new Blob([plain]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        const opened = new Uint8Array(await new Response(stream).arrayBuffer());
        const typeLength = opened[0];
        const type = new TextDecoder().decode(opened.subarray(1, 1 + typeLength));
        if (!IMAGE_TYPES.includes(type)) return new Response(null, { status: 415 });
        return new Response(opened.subarray(1 + typeLength), {
            headers: {
                'Content-Type': type,
                // Not kept by the browser: only the sealed file is cached.
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
                'Content-Security-Policy': "default-src 'none'; sandbox",
            },
        });
    } catch {
        return new Response(null, { status: 422 });
    }
}
