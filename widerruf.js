const form = document.querySelector('#withdrawal-form');
const review = document.querySelector('#withdrawal-review');
const confirm = document.querySelector('#withdrawal-confirm');
const edit = document.querySelector('#withdrawal-edit');
const status = document.querySelector('#withdrawal-status');
const download = document.querySelector('#withdrawal-receipt');
let declaration;

form.hidden = false;
form.addEventListener('submit', event => {
    event.preventDefault();
    declaration = { id: crypto.randomUUID(), ...Object.fromEntries(new FormData(form)) };
    const details = [declaration.name, declaration.email, declaration.reference].map(value => {
        const item = document.createElement('li');
        item.textContent = value.trim();
        return item;
    });
    document.querySelector('#withdrawal-details').replaceChildren(...details);
    form.hidden = true;
    review.hidden = false;
    status.textContent = '';
    document.querySelector('#review-title').focus();
});

edit.addEventListener('click', () => {
    review.hidden = true;
    form.hidden = false;
    form.elements.name.focus();
});

confirm.addEventListener('click', async () => {
    confirm.disabled = true;
    edit.disabled = true;
    status.textContent = 'Der Widerruf wird übermittelt …';
    try {
        const response = await fetch('/api/withdrawals', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-KuH-Request': '1' },
            body: JSON.stringify(declaration)
        });
        const result = await response.json();
        if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
        review.hidden = true;
        if (result.emailSent) {
            status.textContent = 'Dein Widerruf ist eingegangen. Wir haben dir die Eingangsbestätigung per E-Mail geschickt.';
        } else if (result.emailQueued) {
            status.textContent = 'Dein Widerruf ist eingegangen. Du kannst den Beleg jetzt herunterladen. Die E-Mail ist zum Versand vorgemerkt.';
        } else {
            status.textContent = 'Dein Widerruf ist eingegangen. Bitte lade die Eingangsbestätigung herunter. Der E-Mail-Versand war gerade nicht möglich.';
        }
        download.href = URL.createObjectURL(new Blob([result.receipt], { type: 'text/plain;charset=utf-8' }));
        download.hidden = false;
        download.focus();
    } catch (error) {
        status.textContent = error.status ? error.message : 'Die Übermittlung ist fehlgeschlagen. Versuche es erneut oder schreib uns per E-Mail.';
    } finally {
        confirm.disabled = false;
        edit.disabled = false;
    }
});
