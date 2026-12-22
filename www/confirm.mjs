// The app's own "are you sure?" dialog. It replaces the white system confirm() box, so it wears the app's colours, tells the person exactly
// what is about to be deleted, and for anything big makes them TYPE a sentence before the Delete button unlocks (a stray tap can't do it).
//
//   const ok = await askDelete({
//     title: 'Clear your reading log?',
//     items: ['142 days of reading history', '3,870 pages counted'],     // what will be deleted (plain strings, shown as a list)
//     keep: 'Your PDFs and bookshelf are not touched.',                   // optional: what stays safe
//     phrase: 'I want to delete my reading log',                          // optional: when given, it must be typed first (not case sensitive)
//     action: 'Delete reading log',                                       // label of the red button
//   });
//
// Resolves true only when the person chose the red button (and, if a phrase was asked for, typed it). Esc, Cancel, a click outside = false.

let open = null;   // the dialog that is showing right now (only one at a time)

const norm = s => String(s || '').replace(/\s+/g, ' ').trim().toUpperCase();
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const WARN = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>';

export function askDelete({ title = 'Delete this?', lead = 'This will be deleted:', items = [], keep = '', phrase = '', action = 'Delete' } = {}) {
  if (open) open(false);
  return new Promise(resolve => {
    const need = norm(phrase), prevFocus = document.activeElement;
    const root = el('div'); root.id = 'cfm';
    const card = el('div', 'cfmCard'); card.setAttribute('role', 'alertdialog'); card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'cfmT'); card.setAttribute('aria-describedby', 'cfmD');

    const head = el('div', 'cfmHead');
    const ico = el('span', 'cfmIco'); ico.innerHTML = WARN;
    const h = el('h2', null, title); h.id = 'cfmT';
    head.append(ico, h);
    card.append(head);

    const body = el('div', 'cfmBody'); body.id = 'cfmD';
    if (lead) body.append(el('p', 'cfmLead', lead));
    if (items.length) { const ul = el('ul', 'cfmWhat'); for (const t of items) ul.append(el('li', null, typeof t === 'string' ? t : String(t && t.text || ''))); body.append(ul); }
    if (keep) body.append(el('p', 'cfmKeep', keep));
    card.append(body);

    let input = null;
    if (need) {
      const box = el('label', 'cfmType');
      const lab = el('span', 'cfmTypeL'); lab.append('To confirm, type this sentence:');
      const code = el('code', 'cfmPhrase', phrase.toUpperCase());
      input = el('input', 'cfmInput'); input.type = 'text'; input.autocomplete = 'off'; input.spellcheck = false; input.autocapitalize = 'characters';
      input.setAttribute('aria-label', 'Type ' + phrase.toUpperCase() + ' to confirm'); input.placeholder = 'Type it here';
      input.onpaste = input.ondrop = e => e.preventDefault();   // it has to be typed, not pasted
      box.append(lab, code, input); card.append(box);
    }

    const btns = el('div', 'cfmBtns');
    const no = el('button', 'sbtn pri', 'Cancel'); no.type = 'button';
    const yes = el('button', 'sbtn cfmDel nosnd', action); yes.type = 'button'; yes.disabled = !!need;
    btns.append(no, yes); card.append(btns); root.append(card);

    const close = ok => {
      if (open !== close) return; open = null;
      root.classList.add('out'); document.removeEventListener('focusin', trap, true);
      setTimeout(() => root.remove(), 160);
      try { prevFocus && prevFocus.focus && prevFocus.focus({ preventScroll: true }); } catch {}
      resolve(!!ok);
    };
    open = close;
    const ready = () => !need || norm(input.value) === need;
    const sync = () => { const ok = ready(); yes.disabled = !ok; if (input) input.classList.toggle('ok', ok); };
    const go = () => { if (ready()) close(true); else if (input) { input.classList.remove('shake'); void input.offsetWidth; input.classList.add('shake'); input.focus(); } };

    no.onclick = () => close(false);
    yes.onclick = go;
    if (input) input.oninput = sync;
    root.addEventListener('pointerdown', e => { if (e.target === root) close(false); });
    // keys: everything stays inside the dialog (the bookshelf's "type to search" and the shortcuts must not see them)
    root.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close(false); }
      else if (e.key === 'Enter' && e.target !== no) { e.preventDefault(); go(); }
      else if (e.key === 'Tab') {
        const f = [...card.querySelectorAll('input,button:not(:disabled)')]; if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    const trap = e => { if (!card.contains(e.target)) (input || no).focus({ preventScroll: true }); };
    document.addEventListener('focusin', trap, true);

    document.body.append(root);
    (input || no).focus({ preventScroll: true });
  });
}

/** True while the dialog is on screen (the app's own Esc handler checks this so Esc only closes the dialog, not the panel behind it). */
export const confirmOpen = () => !!open;
