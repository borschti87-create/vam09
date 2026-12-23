const login = document.querySelector('#admin-login');
const totpField = document.querySelector('#admin-totp-field');
const panel = document.querySelector('#admin-panel');
const schedule = document.querySelector('#admin-slots');
const message = document.querySelector('#admin-status');
const bookings = document.querySelector('#admin-bookings');
const linkedDayBooking = document.querySelector('#admin-linked-day-booking');
const requests = document.querySelector('#admin-requests');
const withdrawals = document.querySelector('#admin-withdrawals');
const withdrawalDate = new Intl.DateTimeFormat('de-DE', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin'
});
const deepLink = new URLSearchParams(location.search);
const linkedApproval = document.querySelector('#admin-zusage');
const linkedApprovalContent = document.querySelector('#admin-zusage-inhalt');
const monthInput = document.querySelector('#admin-month');
const previousMonth = document.querySelector('#admin-month-prev');
const nextMonth = document.querySelector('#admin-month-next');
const weekdays = document.querySelector('#admin-weekdays');
const slotStatus = document.querySelector('#admin-slot-status');
const settingsPanel = document.querySelector('#admin-einstellungen');
const settingsForm = document.querySelector('#admin-settings');
const testEmailForm = document.querySelector('#admin-test-email');
const monthStatus = document.querySelector('#admin-month-status');
const settingsStatus = document.querySelector('#admin-settings-status');
const testStatus = document.querySelector('#admin-test-status');
const monthDays = document.querySelector('#admin-month-days');
const monthTotals = document.querySelector('#admin-month-totals');
const monthList = document.querySelector('#admin-month-list');
const monthListTitle = document.querySelector('#admin-month-list-title');
const monthListItems = document.querySelector('#admin-month-list-items');
const monthLabels = { free: 'Freie Stunden', booked: 'Buchungen', unpaid: 'Unbezahlt', cancelled: 'Storniert', rejected: 'Abgelehnt', pending: 'Offene Anfragen' };
const rejectionDialog = document.querySelector('#admin-rejection');
const rejectionForm = document.querySelector('#admin-rejection-form');
const rejectionStatus = document.querySelector('#admin-rejection-status');
const yearOverview = document.querySelector('#admin-jahr');
const yearInput = document.querySelector('#admin-year');
const yearMonths = document.querySelector('#admin-year-months');
const yearStatus = document.querySelector('#admin-year-status');
const dateLabel = new Intl.DateTimeFormat('de-DE', { dateStyle: 'full', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
let monthRequest;
let monthCategory;
let rejectionBooking;
let decisionAction;
let yearRequest;
let canSendTest = false;
const rooms = { proberaum: 'KuH-Proberaum', werkstatt: 'KuH-DIY-Werkstatt' };
const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const hourLabel = hour => `${String(hour).padStart(2, '0')}:00`;
const pagedListRequests = new WeakMap();
const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());
schedule.elements.day.value = today;
monthInput.value = today.slice(0, 7);

for (let hour = 0; hour <= 24; hour++) {
    if (hour < 24) schedule.elements.hour.add(new Option(hourLabel(hour), hour, hour === 16, hour === 16));
    if (hour > 0) schedule.elements.end.add(new Option(hourLabel(hour), hour, hour === 20, hour === 20));
}

let sessionTimer;

async function api(path, data, signal) {
    const response = await fetch(path, data === undefined ? { signal } : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-KuH-Request': '1' },
        body: JSON.stringify(data)
    });
    const ttl = Number(response.headers.get('X-KuH-Session-Ttl'));
    if (ttl > 0) {
        clearTimeout(sessionTimer);
        sessionTimer = setTimeout(() => {
            showLogin();
            message.textContent = 'Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.';
        }, ttl);
    }
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
    return result;
}

async function updateLoginOptions() {
    try {
        const { totpRequired } = await api('/api/admin/login');
        totpField.hidden = !totpRequired;
        login.elements.totp.disabled = !totpRequired;
        login.elements.totp.required = totpRequired;
    } catch {
        // Die nächste Anmeldung wird weiterhin serverseitig geprüft.
    }
}

function showLogin() {
    clearTimeout(sessionTimer);
    for (const list of [requests, withdrawals, bookings, monthListItems]) resetPagedList(list);
    linkedDayBooking.replaceChildren();
    monthRequest?.abort();
    yearRequest?.abort();
    yearMonths.replaceChildren();
    yearOverview.open = false;
    monthCategory = undefined;
    monthList.hidden = true;
    if (rejectionDialog.open) rejectionDialog.close();
    settingsPanel.open = false;
    settingsForm.reset();
    settingsForm.querySelector('button').disabled = true;
    settingsForm.querySelectorAll('fieldset').forEach(fieldset => { fieldset.disabled = true; });
    testEmailForm.reset();
    monthDays.replaceChildren();
    monthTotals.replaceChildren();
    settingsStatus.textContent = '';
    testStatus.textContent = '';
    linkedApproval.hidden = true;
    linkedApprovalContent.replaceChildren();
    login.elements.totp.value = '';
    login.hidden = false;
    panel.hidden = true;
    void updateLoginOptions();
    schedule.reset();
    weekdays.hidden = true;
    slotStatus.textContent = '';
    document.querySelector('#admin-hours').textContent = '';
}

function showError(error, authenticated = true) {
    if (error.status === 401 && authenticated) showLogin();
    message.textContent = error.status ? error.message : 'Der Buchungsserver konnte nicht erreicht werden.';
}

function text(tag, content) {
    const element = document.createElement(tag);
    element.textContent = content;
    return element;
}

function bookingAction(booking, label, action, confirmText) {
    const button = text('button', label);
    button.type = 'button';
    button.className = 'button button-small button-line';
    button.addEventListener('click', () => {
        if (['reject', 'cancel', 'correct-reason'].includes(action)) {
            rejectionBooking = booking;
            decisionAction = action;
            rejectionForm.reset();
            rejectionStatus.textContent = '';
            document.querySelector('#admin-rejection-context').textContent = `${booking.reference} · ${rooms[booking.room]}`;
            const titles = { reject: 'Anfrage ablehnen', cancel: 'Buchung stornieren', 'correct-reason': 'Begründung korrigieren' };
            const labels = { reject: 'Ablehnen und E-Mail senden', cancel: 'Stornieren und E-Mail senden', 'correct-reason': 'Korrektur per E-Mail senden' };
            document.querySelector('#admin-rejection-title').textContent = titles[action];
            rejectionSubmit.textContent = labels[action];
            if (action === 'correct-reason') rejectionForm.elements.reason.value = booking.rejection_reason ?? booking.cancellation_reason ?? '';
            rejectionDialog.showModal();
        } else if (!confirmText || window.confirm(confirmText)) {
            performBookingAction(booking, { action }, button);
        }
    });
    return button;
}

async function performBookingAction(booking, payload, button, errorStatus = message) {
    const { action } = payload;
    button.disabled = true;
    try {
        const result = await api(`/api/admin/bookings/${booking.id}`, payload);
        if (result.emailQueued) {
            message.textContent = ['paid', 'retry-payment-mail'].includes(action)
                ? 'Zahlung verbucht. Die Bestätigung ist zum Versand vorgemerkt.'
                : 'Gespeichert. Die E-Mail ist zum Versand vorgemerkt.';
        } else if (action === 'retry-payment-mail') {
            message.textContent = result.emailSent ? 'Zahlungsbestätigung verschickt.' : 'Zahlungsbestätigung konnte nicht verschickt werden. Prüfe den regulären Mailversand.';
        } else if (action === 'paid') {
            message.textContent = result.emailSent === false
                ? 'Zahlung verbucht. Die Bestätigung konnte nicht per E-Mail verschickt werden.'
                : result.emailSent ? 'Zahlung verbucht und per E-Mail bestätigt.' : 'Zahlung verbucht.';
        } else if (action === 'retry-mail') {
            message.textContent = result.emailSent ? 'E-Mail verschickt.' : 'E-Mail konnte nicht verschickt werden.';
        } else if (['reject', 'cancel', 'correct-reason'].includes(action)) {
            message.textContent = result.emailSent ? 'Gespeichert und per E-Mail mitgeteilt.' : 'Gespeichert. Die E-Mail konnte nicht verschickt werden.';
        } else {
            message.textContent = result.emailSent === false
                ? 'Entscheidung gespeichert. Die E-Mail konnte nicht verschickt werden.'
                : 'Buchung aktualisiert.';
        }
        await Promise.all([load(), loadMonth(), loadRequests(), loadYear()]);
        return true;
    } catch (error) {
        if (errorStatus === message || error.status === 401) showError(error);
        else errorStatus.textContent = error.status ? error.message : 'Der Buchungsserver konnte nicht erreicht werden.';
        return false;
    } finally {
        button.disabled = false;
    }
}

const rejectionSubmit = rejectionForm.querySelector('button[type="submit"]');
document.querySelector('#admin-rejection-cancel').addEventListener('click', () => {
    if (!rejectionSubmit.disabled) rejectionDialog.close();
});
rejectionDialog.addEventListener('cancel', event => {
    if (rejectionSubmit.disabled) event.preventDefault();
});
rejectionForm.addEventListener('submit', async event => {
    event.preventDefault();
    rejectionStatus.textContent = '';
    const saved = await performBookingAction(rejectionBooking, { action: decisionAction, reason: rejectionForm.elements.reason.value }, event.submitter, rejectionStatus);
    if (saved) {
        rejectionDialog.close();
        if (!monthList.hidden) monthListTitle.focus();
        else document.querySelector('#admin-bookings-title').focus();
    }
});

function displayBooking(booking) {
    const card = document.createElement('article');
    card.className = 'admin-booking';
    if (!booking.day) card.id = `buchung-${booking.id}`;
    card.tabIndex = -1;
    const paymentStatus = booking.paid ? 'bezahlt' : 'unbezahlt';
    const pending = booking.approval_status === 'pending';
    const rejected = booking.approval_status === 'rejected';
    const status = pending ? (booking.contact_deleted ? 'Anfrage abgelaufen' : 'Anfrage offen')
        : rejected ? 'Anfrage abgelehnt' : booking.cancelled ? 'Storniert' : `Bestätigt · ${paymentStatus}`;
    const date = booking.day ? `${dateLabel.format(new Date(booking.day))} · ` : '';
    card.append(
        text('h3', `${date}${hourLabel(booking.start_hour)}–${hourLabel(booking.start_hour + booking.hours)} · ${rooms[booking.room]}`),
        text('p', `${booking.reference} · ${status} · ${euro.format(booking.cents / 100)}`),
        text('p', booking.contact_deleted ? 'Kontaktdaten nach Ablauf der Löschfrist entfernt.' : `${booking.name} · ${booking.email}`)
    );
    const reason = rejected ? booking.rejection_reason : booking.cancellation_reason;
    if (reason) {
        const caption = text('p', `Begründung: ${reason}`);
        caption.className = 'admin-decision-reason';
        card.append(caption);
    }
    const actions = document.createElement('div');
    actions.className = 'admin-actions';
    if (pending && !booking.contact_deleted) {
        actions.append(
            bookingAction(booking, 'Zusage erteilen', 'approve'),
            bookingAction(booking, 'Anfrage ablehnen', 'reject')
        );
    } else if (!pending && !booking.cancelled) {
        actions.append(
            booking.paid
                ? bookingAction(booking, 'Zahlungsstatus zurücksetzen', 'unpaid', 'Hast du die Zahlung bereits erstattet oder möchtest du einen Erfassungsfehler korrigieren?')
                : bookingAction(booking, 'Zahlung verbuchen', 'paid')
        );
        if (!booking.contact_deleted) actions.append(bookingAction(booking, 'Stornieren', 'cancel'));
        if (booking.paid && !booking.payment_email_sent && !booking.contact_deleted) {
            actions.append(bookingAction(booking, 'Zahlungsbestätigung senden', 'retry-payment-mail'));
        }
    }
    if (booking.cancelled && !booking.contact_deleted) actions.append(bookingAction(booking, 'Begründung korrigieren', 'correct-reason'));
    const messageOutstanding = pending ? !booking.request_email_sent : !booking.email_sent;
    const retryMail = booking.cancelled && !rejected ? booking.has_decision_email && !booking.cancellation_email_sent : messageOutstanding;
    if (!booking.contact_deleted && retryMail) {
        actions.append(bookingAction(booking, 'E-Mail erneut versuchen', 'retry-mail'));
    }
    if (booking.decision_email_pending) card.append(text('p', 'Buchungs-E-Mail · Versand ausstehend'));
    if (booking.payment_email_pending) card.append(text('p', 'Zahlungsbestätigung · Versand ausstehend'));
    if (actions.childElementCount) card.append(actions);
    return card;
}

function renderLinkedApproval(day, dayBookings) {
    linkedApproval.hidden = deepLink.get('aktion') !== 'zusage' || deepLink.get('tag') !== day;
    if (linkedApproval.hidden) return;
    const booking = dayBookings.find(entry => entry.id === deepLink.get('anfrage'));
    if (!booking) {
        linkedApprovalContent.replaceChildren(text('p', 'Diese Buchungsanfrage konnte nicht gefunden werden.'));
        return;
    }
    const summary = text('p', `${booking.reference} · ${rooms[booking.room]} · ${dateLabel.format(new Date(day))} · ${hourLabel(booking.start_hour)}–${hourLabel(booking.start_hour + booking.hours)} Uhr · ${euro.format(booking.cents / 100)}`);
    if (booking.approval_status !== 'pending' || booking.contact_deleted) {
        const status = booking.approval_status === 'approved' && !booking.cancelled ? 'Die Buchung wurde bereits bestätigt.' : 'Diese Anfrage ist nicht mehr offen.';
        linkedApprovalContent.replaceChildren(summary, text('p', status));
        return;
    }
    const button = bookingAction(booking, 'Buchung verbindlich zusagen', 'approve');
    button.classList.replace('button-line', 'button-dark');
    linkedApprovalContent.replaceChildren(summary, text('p', 'Mit deiner Zusage wird der Termin bestätigt und die buchende Person erhält eine E-Mail.'), button);
}

function resetPagedList(container) {
    pagedListRequests.get(container)?.abort();
    pagedListRequests.delete(container);
    container.replaceChildren();
}

async function loadPagedList(container, path, parameters, listName, render, emptyText, firstPage) {
    resetPagedList(container);
    const request = new AbortController();
    pagedListRequests.set(container, request);
    const items = document.createElement('div');
    const status = text('p', 'Liste wird geladen …');
    status.setAttribute('role', 'status');
    status.tabIndex = -1;
    const more = text('button', 'Weitere anzeigen');
    more.className = 'button button-small button-line';
    more.type = 'button';
    more.hidden = true;
    container.replaceChildren(items, status, more);
    let cursor = null;
    let loaded = 0;
    let first = true;
    let stale = false;

    async function showPage() {
        if (stale) return loadPagedList(container, path, parameters, listName, render, emptyText, firstPage);
        const keepFocus = !more.hidden && document.activeElement === more;
        more.disabled = true;
        const query = new URLSearchParams(parameters);
        if (cursor) query.set('after', cursor);
        try {
            const result = await api(`${path}?${query}`, undefined, request.signal);
            if (request.signal.aborted) return;
            if (first) firstPage?.(result);
            const entries = result[listName];
            items.append(...entries.map(render));
            loaded += entries.length;
            first = false;
            cursor = result.page.next;
            stale = !cursor && loaded < result.page.total;
            status.textContent = stale ? 'Die Liste hat sich geändert. Bitte lade sie erneut.'
                : loaded ? `${loaded} von ${Math.max(loaded, result.page.total)} Einträgen angezeigt` : emptyText;
            more.textContent = stale ? 'Liste neu laden' : 'Weitere anzeigen';
            more.hidden = !cursor && !stale;
            if (more.hidden && keepFocus) status.focus({ preventScroll: true });
        } catch (error) {
            if (request.signal.aborted) return;
            if (error.status === 401) return showError(error);
            status.textContent = 'Die Liste konnte nicht geladen werden.';
            more.textContent = 'Erneut versuchen';
            more.hidden = false;
        } finally {
            more.disabled = false;
        }
    }

    more.addEventListener('click', showPage);
    await showPage();
}

function loadRequests() {
    return loadPagedList(requests, '/api/admin/requests', {}, 'requests', request => {
        const url = new URLSearchParams({ tag: request.day, anfrage: request.id });
        const label = `${dateLabel.format(new Date(request.day))}, ${hourLabel(request.start_hour)} · ${rooms[request.room]} · ${request.reference}`;
        const link = text('a', label);
        link.className = 'text-link';
        link.href = `admin.html?${url}`;
        const item = document.createElement('p');
        item.append(link);
        if (!request.request_email_sent) item.append(' · E-Mail ausstehend');
        return item;
    }, 'Zurzeit gibt es keine offenen Anfragen.');
}

function loadWithdrawals() {
    return loadPagedList(withdrawals, '/api/admin/withdrawals', {}, 'withdrawals', entry => {
        const item = document.createElement('article');
        item.className = 'calendar-panel';
        const date = withdrawalDate.format(new Date(entry.received_at));
        const done = text('button', 'Als bearbeitet markieren');
        done.className = 'button button-small button-line';
        done.type = 'button';
        done.addEventListener('click', async () => {
            done.disabled = true;
            try {
                await api(`/api/admin/withdrawals/${entry.id}`, {});
                await loadWithdrawals();
            } catch (error) {
                showError(error);
                done.disabled = false;
            }
        });
        item.append(text('h3', entry.booking_reference), text('p', `${entry.name} · ${entry.email}`),
            text('p', `Eingang am ${date} Uhr · ${entry.id}`));
        if (entry.overdue) {
            const status = document.createElement('p');
            status.append(text('strong', 'Seit mindestens 7 Tagen offen'));
            item.append(status);
        }
        item.append(done);
        return item;
    }, 'Zurzeit gibt es keine offenen Widerrufe.');
}

function load() {
    if (!schedule.elements.day.validity.valid) return;
    const day = schedule.elements.day.value;
    const bookingId = deepLink.get('tag') === day ? deepLink.get('anfrage') : null;
    const query = { day };
    if (bookingId && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(bookingId)) query.booking = bookingId;
    linkedDayBooking.replaceChildren();
    linkedApproval.hidden = true;
    document.querySelector('#admin-hours').textContent = '';
    return loadPagedList(bookings, '/api/admin/schedule', query, 'bookings', booking => {
        if (booking.id === bookingId) linkedDayBooking.replaceChildren();
        return displayBooking(booking);
    }, 'Für diesen Tag gibt es keine Buchungen.', result => {
        const open = result.hours.filter(entry => entry.room === schedule.elements.room.value).map(entry => hourLabel(entry.hour));
        document.querySelector('#admin-hours').textContent = open.length
            ? `Freie Stunden im gewählten Raum: ${open.join(', ')}`
            : 'Im gewählten Raum sind keine freien Stunden hinterlegt.';
        document.querySelector('#admin-bookings-title').textContent = `Buchungen am ${dateLabel.format(new Date(day))}`;
        linkedDayBooking.replaceChildren();
        const linked = result.linkedBooking;
        if (linked && !result.bookings.some(entry => entry.id === linked.id)) {
            linkedDayBooking.append(text('p', 'Verlinkte Buchung'), displayBooking(linked));
        }
        renderLinkedApproval(day, linked ? [linked] : result.bookings);
    });
}

async function showPanel() {
    login.hidden = true;
    panel.hidden = false;
    if (location.hash === '#admin-einstellungen') settingsPanel.open = true;
    const linkedDay = deepLink.get('tag') || '';
    if (/^20\d{2}-\d{2}-\d{2}$/.test(linkedDay)) schedule.elements.day.value = linkedDay;
    if (!schedule.elements.day.value) schedule.elements.day.value = today;
    monthInput.value = schedule.elements.day.value.slice(0, 7);
    yearInput.value = monthInput.value.slice(0, 4);
    updateRange();
    await Promise.all([load(), loadMonth(), loadSettings(), loadRequests(), loadWithdrawals()]);
    if (!linkedApproval.hidden) document.querySelector('#admin-zusage-titel').focus();
    else if (location.hash === '#admin-anfragen') document.querySelector('#admin-anfragen-titel').focus();
    else if (location.hash === '#admin-widerrufe') document.querySelector('#admin-widerrufe-titel').focus();
    else document.getElementById(`buchung-${deepLink.get('anfrage')}`)?.focus();
}

function updateRange() {
    const { day, until } = schedule.elements;
    until.min = day.value;
    if (until.value && until.value < day.value) until.value = '';
    weekdays.hidden = !until.value || until.value === day.value;
}

function markSelectedDay() {
    for (const button of monthDays.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.day === schedule.elements.day.value));
    }
}

function renderMonth(month, entries) {
    const first = new Date(`${month}-01`);
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    const offset = (first.getUTCDay() + 6) % 7;
    const nodes = Array.from({ length: offset }, () => document.createElement('span'));
    for (let number = 1; number <= last; number++) {
        const day = `${month}-${String(number).padStart(2, '0')}`;
        const { free = 0, booked = 0 } = entries.get(day) || {};
        const button = text('button', number);
        button.type = 'button';
        button.className = 'calendar-day';
        button.dataset.day = day;
        button.classList.toggle('has-free', Boolean(free));
        button.classList.toggle('has-booking', Boolean(booked));
        button.setAttribute('aria-label', `${dateLabel.format(new Date(day))} · ${free} Std. frei · ${booked} ${booked === 1 ? 'Buchung' : 'Buchungen'}`);
        if (day === today) button.setAttribute('aria-current', 'date');
        button.addEventListener('click', () => {
            schedule.elements.day.value = day;
            schedule.elements.until.value = '';
            updateRange();
            markSelectedDay();
            slotStatus.textContent = '';
            load();
        });
        nodes.push(button);
    }
    monthDays.replaceChildren(...nodes);
    markSelectedDay();
}

function loadMonthList(focus = false) {
    if (!monthCategory || !monthInput.validity.valid) {
        resetPagedList(monthListItems);
        return;
    }
    const month = monthInput.value;
    const category = monthCategory;
    monthList.hidden = false;
    monthListTitle.textContent = `${monthLabels[category]} · ${monthLabel.format(new Date(`${month}-01`))}`;
    if (focus) monthListTitle.focus();
    return loadPagedList(monthListItems, '/api/admin/month/details', { month, category },
        category === 'free' ? 'hours' : 'bookings', category === 'free' ? displayOpenHours : displayBooking,
        'Keine Einträge in dieser Kategorie.');
}

function displayOpenHours(entry) {
    const item = document.createElement('article');
    const button = text('button', 'Tag im Kalender öffnen');
    button.type = 'button';
    button.className = 'button button-small button-line';
    button.addEventListener('click', () => {
        schedule.elements.day.value = entry.day;
        schedule.elements.until.value = '';
        schedule.elements.room.value = entry.room;
        schedule.elements.day.dispatchEvent(new Event('change'));
        schedule.elements.day.focus();
    });
    item.append(text('h3', `${dateLabel.format(new Date(entry.day))} · ${rooms[entry.room]}`),
        text('p', entry.hours.map(hourLabel).join(' · ')), button);
    return item;
}

async function loadMonth(focusList = false) {
    if (!monthInput.validity.valid) return;
    monthRequest?.abort();
    const request = new AbortController();
    monthRequest = request;
    const month = monthInput.value;
    previousMonth.disabled = month <= monthInput.min;
    nextMonth.disabled = month >= monthInput.max;
    if (monthDays.dataset.month !== month) {
        monthDays.dataset.month = month;
        resetPagedList(monthListItems);
        monthList.hidden = true;
        monthTotals.replaceChildren();
        renderMonth(month, new Map());
    }
    monthStatus.textContent = 'Monat wird geladen …';
    try {
        const result = await api(`/api/admin/month?${new URLSearchParams({ month })}`, undefined, request.signal);
        if (request.signal.aborted) return;
        const all = new Map(result.times.map(item => [item.day, {free: item.free}]));
        for (const item of result.bookings) {
            all.set(item.day, { ...all.get(item.day), ...item });
        }
        monthTotals.replaceChildren(...Object.entries(monthLabels).map(([key, label]) => {
            const count = [...all.values()].reduce((total, entry) => total + (entry[key] ?? 0), 0);
            const button = text('button', count);
            button.type = 'button';
            button.dataset.category = key;
            button.setAttribute('aria-label', `${label}: ${count}`);
            button.setAttribute('aria-controls', monthList.id);
            button.setAttribute('aria-pressed', String(monthCategory === key));
            button.addEventListener('click', () => {
                monthCategory = key;
                for (const item of monthTotals.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
                loadMonthList(true);
            });
            const value = document.createElement('dd');
            value.append(button);
            const card = document.createElement('div');
            card.append(text('dt', label), value);
            return card;
        }));
        renderMonth(month, all);
        monthStatus.textContent = all.size ? '' : 'Für diesen Monat gibt es noch keine Zeiten oder Buchungen.';
        await loadMonthList(focusList === true);
    } catch (error) {
        if (request.signal.aborted) return;
        monthStatus.textContent = '';
        showError(error);
    }
}

async function loadYear() {
    if (!yearOverview.open || !yearInput.validity.valid) return;
    yearRequest?.abort();
    const request = new AbortController();
    yearRequest = request;
    const year = yearInput.value;
    document.querySelector('#admin-year-prev').disabled = Number(year) <= Number(yearInput.min);
    document.querySelector('#admin-year-next').disabled = Number(year) >= Number(yearInput.max);
    yearStatus.textContent = 'Jahr wird geladen …';
    try {
        const result = await api(`/api/admin/year?${new URLSearchParams({ year })}`, undefined, request.signal);
        if (request.signal.aborted) return;
        const months = new Map(result.times.map(item => [item.month, item]));
        for (const item of result.bookings) months.set(item.month, { ...months.get(item.month), ...item });
        const cards = Array.from({ length: 12 }, (_, index) => {
            const month = `${year}-${String(index + 1).padStart(2, '0')}`;
            const label = monthLabel.format(new Date(`${month}-01`));
            const counts = months.get(index + 1) ?? {};
            const card = document.createElement('article');
            card.className = 'calendar-panel';
            const metrics = document.createElement('dl');
            metrics.className = 'admin-metrics';
            for (const [category, categoryLabel] of Object.entries(monthLabels)) {
                const count = counts[category] ?? 0;
                const button = text('button', count);
                button.type = 'button';
                button.setAttribute('aria-label', `${label}, ${categoryLabel}: ${count}`);
                button.addEventListener('click', () => {
                    monthInput.value = month;
                    monthCategory = category;
                    loadMonth(true);
                });
                const value = document.createElement('dd');
                value.append(button);
                const entry = document.createElement('div');
                entry.append(text('dt', categoryLabel), value);
                metrics.append(entry);
            }
            card.append(text('h3', label), metrics);
            return card;
        });
        yearMonths.replaceChildren(...cards);
        yearStatus.textContent = '';
    } catch (error) {
        if (request.signal.aborted) return;
        if (error.status === 401) showError(error);
        else yearStatus.textContent = 'Die Jahresübersicht konnte nicht geladen werden.';
    }
}

function moveYear(offset) {
    const year = (yearInput.valueAsNumber || Number(today.slice(0, 4))) + offset;
    if (year < Number(yearInput.min) || year > Number(yearInput.max)) return;
    yearInput.value = year;
    loadYear();
}

document.querySelector('#admin-year-link').addEventListener('click', () => { yearOverview.open = true; });
document.querySelector('#admin-settings-link').addEventListener('click', () => { settingsPanel.open = true; });
yearOverview.addEventListener('toggle', () => {
    if (yearOverview.open) loadYear();
    else yearRequest?.abort();
});
yearInput.addEventListener('change', loadYear);
document.querySelector('#admin-year-prev').addEventListener('click', () => moveYear(-1));
document.querySelector('#admin-year-next').addEventListener('click', () => moveYear(1));

function moveMonth(direction) {
    const target = new Date(`${monthInput.value || today.slice(0, 7)}-01`);
    target.setUTCMonth(target.getUTCMonth() + direction);
    const month = target.toISOString().slice(0, 7);
    if (month < monthInput.min || month > monthInput.max) return;
    monthInput.value = month;
    loadMonth();
}

function displaySettings(result) {
    settingsForm.elements.paypal.value = result.paypal;
    settingsForm.elements.paypalEnabled.checked = result.paypalEnabled;
    settingsForm.elements.emailFrom.value = result.emailFrom;
    settingsForm.elements.emailEnabled.checked = result.emailEnabled;
    settingsForm.elements.approvalRequired.checked = result.approvalRequired;
    settingsForm.elements.approvalEmail.value = result.approvalEmail;
    settingsForm.elements.emailKey.value = '';
    settingsForm.elements.removeEmailKey.checked = false;
    const keyStatus = document.querySelector('#admin-key-status');
    if (result.emailKeyUnreadable) {
        keyStatus.textContent = 'Der hinterlegte Schlüssel kann nicht gelesen werden. Prüfe die Hosting-Konfiguration oder hinterlege den Resend-Schlüssel erneut.';
    } else {
        keyStatus.textContent = result.emailKeySet
            ? 'Ein Schlüssel ist hinterlegt. Lass das Feld leer, um ihn zu behalten.'
            : 'Noch kein Schlüssel hinterlegt.';
    }
    canSendTest = result.emailKeySet;
    testEmailForm.querySelector('button').disabled = !canSendTest;
}

async function loadSettings() {
    try {
        displaySettings(await api('/api/admin/settings'));
        settingsForm.querySelectorAll('fieldset').forEach(fieldset => { fieldset.disabled = false; });
        settingsForm.querySelector('button').disabled = false;
    } catch (error) {
        showError(error);
    }
}

settingsForm.addEventListener('submit', async event => {
    event.preventDefault();
    const fields = settingsForm.elements;
    const button = event.submitter;
    button.disabled = true;
    settingsStatus.textContent = '';
    testStatus.textContent = '';
    try {
        displaySettings(await api('/api/admin/settings', {
            paypal: fields.paypal.value, paypalEnabled: fields.paypalEnabled.checked,
            emailFrom: fields.emailFrom.value, emailEnabled: fields.emailEnabled.checked,
            emailKey: fields.emailKey.value, removeEmailKey: fields.removeEmailKey.checked,
            approvalRequired: fields.approvalRequired.checked, approvalEmail: fields.approvalEmail.value
        }));
        settingsStatus.textContent = 'Einstellungen gespeichert.';
    } catch (error) {
        if (error.status === 401) showLogin();
        settingsStatus.textContent = error.status ? error.message : 'Einstellungen konnten nicht gespeichert werden.';
    } finally {
        button.disabled = false;
    }
});

testEmailForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    testStatus.textContent = 'Test-E-Mail wird gesendet …';
    try {
        await api('/api/admin/test-email', { email: testEmailForm.elements.email.value, sandbox: testEmailForm.elements.sandbox.checked });
        testStatus.textContent = 'Der E-Mail-Anbieter hat die Test-E-Mail angenommen.';
    } catch (error) {
        if (error.status === 401) showLogin();
        testStatus.textContent = error.status ? error.message : 'Die Test-E-Mail konnte nicht gesendet werden.';
    } finally {
        button.disabled = !canSendTest;
    }
});

monthInput.addEventListener('change', loadMonth);
previousMonth.addEventListener('click', () => moveMonth(-1));
nextMonth.addEventListener('click', () => moveMonth(1));
login.addEventListener('submit', async event => {
    event.preventDefault();
    const button = login.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
        await api('/api/admin/login', {
            username: login.elements.username.value,
            password: login.elements.password.value,
            ...(totpField.hidden ? {} : { totp: login.elements.totp.value })
        });
        login.reset();
        message.textContent = '';
        await showPanel();
    } catch (error) {
        login.elements.password.value = '';
        login.elements.totp.value = '';
        showError(error, false);
        if (error.status === 401) await updateLoginOptions();
    } finally {
        button.disabled = false;
    }
});
document.querySelector('#admin-logout').addEventListener('click', async () => {
    try {
        await api('/api/admin/logout', {});
        message.textContent = 'Du bist abgemeldet.';
        showLogin();
    } catch (error) {
        showError(error);
    }
});
schedule.elements.day.addEventListener('change', () => {
    if (!schedule.elements.day.validity.valid) return;
    updateRange();
    markSelectedDay();
    slotStatus.textContent = '';
    const selectedMonth = schedule.elements.day.value.slice(0, 7);
    if (monthInput.value !== selectedMonth) {
        monthInput.value = selectedMonth;
        loadMonth();
    }
    load();
});
schedule.elements.until.addEventListener('change', updateRange);
schedule.elements.room.addEventListener('change', load);
schedule.addEventListener('submit', async event => {
    event.preventDefault();
    const { room, day, until, hour, end } = schedule.elements;
    const open = event.submitter.value === 'open';
    const range = !weekdays.hidden;
    if (!open && range && !window.confirm('Freie Stunden im gewählten Zeitraum sperren? Bereits gebuchte Stunden bleiben reserviert.')) return;
    const payload = { room: room.value, day: day.value, hour: Number(hour.value), end: Number(end.value), open };
    if (range) {
        payload.until = until.value;
        payload.weekdays = Array.from(weekdays.querySelectorAll('input:checked'), field => Number(field.value));
    }
    const buttons = schedule.querySelectorAll('button[type="submit"]');
    buttons.forEach(button => { button.disabled = true; });
    slotStatus.textContent = 'Zeiten werden gespeichert …';
    try {
        const { changedHours, changedDays } = await api('/api/admin/slots', payload);
        const hoursLabel = changedHours === 1 ? 'Stunde' : 'Stunden';
        const daysLabel = changedDays === 1 ? 'Tag' : 'Tagen';
        slotStatus.textContent = changedHours
            ? `${changedHours} ${hoursLabel} an ${changedDays} ${daysLabel} ${open ? 'freigegeben' : 'gesperrt'}.`
            : 'Keine Zeiten geändert.';
        await Promise.all([load(), loadMonth(), loadYear()]);
    } catch (error) {
        if (error.status === 401) showError(error);
        else slotStatus.textContent = error.status ? error.message : 'Die Zeiten konnten nicht gespeichert werden.';
    } finally {
        buttons.forEach(button => { button.disabled = false; });
    }
});

api('/api/admin/session').then(showPanel).catch(error => {
    showLogin();
    if (error.status !== 401) showError(error, false);
});
