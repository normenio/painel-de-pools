// SPDX-License-Identifier: GPL-2.0-or-later
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    r();
    return GLib.SOURCE_REMOVE;
}));

// GET (sem body) ou POST JSON; devolve o JSON da resposta.
// Em 429 (limite de pedidos) espera e tenta de novo, até 3 vezes.
export async function httpJSON(session, url, {body = null, cancellable = null} = {}, tries = 3) {
    const msg = Soup.Message.new(body ? 'POST' : 'GET', url);
    if (body) {
        const bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify(body)));
        msg.set_request_body_from_bytes('application/json', bytes);
    }
    const res = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancellable);
    const status = msg.status_code; // número; get_status() falha em códigos fora do enum (ex.: 429)
    if (status === 429 && tries > 1 && !cancellable?.is_cancelled()) {
        await sleep(1500);
        return httpJSON(session, url, {body, cancellable}, tries - 1);
    }
    if (status !== 200) {
        const e = new Error(`HTTP ${status}`);
        e.status = status;
        throw e;
    }
    return JSON.parse(new TextDecoder().decode(res.get_data() ?? new Uint8Array()));
}
