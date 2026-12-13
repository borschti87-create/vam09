# VAM 09 und KuH-Raumbuchung

Die Vereinswebsite und die Buchungsverwaltung laufen gemeinsam auf einem Node.js-Server. Der öffentliche Kalender zeigt nur vom Vorstand freigegebene Stunden. Der Server reserviert jede Stunde einer Buchung in einer einzigen Datenbanktransaktion. Die Oberfläche zeigt anschließend eine Buchungsnummer.

## Lokal starten

Node.js 24 installieren, dann im Projektordner ausführen.

```sh
npm ci
ADMIN_PASSWORD='<eigenes Passwort mit mindestens 24 Zeichen>' npm start
```

Die Website ist unter http://localhost:3000 erreichbar. Unter http://localhost:3000/admin.html mit `vam09-vorstand` und dem gewählten Passwort anmelden und für einen zukünftigen Termin Stunden freigeben. Danach lässt sich der Termin unter http://localhost:3000/buchung.html buchen. Lokal speichert die eingebettete PostgreSQL-Datenbank die Daten im Git-ignorierten Ordner `.kuh-data`.

```sh
npm test
```

## Hosting für den Verein

Die Vereinswebsite und der aktive KuH-Kalender laufen bei Nodion. Der alte Render-Webdienst `vam09-kuh-s3qy.onrender.com` liefert über den normalen Startbefehl nur die Weiterleitung. Seine Buchungs-API ist dort abgeschaltet.

### PostgreSQL bei Nodion

Nach Aktivierung von **Private TLS** und Prüfung des von Nodion angegebenen privaten Hostnamens `DATABASE_REQUIRE_TLS=true` für die App setzen und neu deployen. Wenn Nodion für TLS eine eigene Adresse oder einen anderen Port anzeigt, zusätzlich `DATABASE_TLS_HOST` und `DATABASE_TLS_PORT` aus **Private TLS** übernehmen. Die App prüft die Zertifikatskette und den Hostnamen. Die aktive Verbindung lässt sich in `pg_stat_activity` unter `vam09-web` und in `pg_stat_ssl` prüfen.

Die Datenbankrolle `vam09_app` ohne Administratorrechte und Rollenmitgliedschaften getrennt anlegen. Das [Berechtigungsskript](migrations/002-booking-runtime-grants.sql) als Schemaeigentümer ausführen. Die private URL für diese Rolle als `DATABASE_RUNTIME_URL` hinterlegen. Die App verwendet diesen Zugang vorrangig, erzwingt dabei geprüftes TLS und überspringt Schemaänderungen beim Start. Nach dem Wechsel Datenbankrolle, TLS, Gesundheitscheck und Buchungskalender prüfen. Anschließend die alte privilegierte Datenbankbindung aus der App-Umgebung entfernen und erneut deployen.

Schemaänderungen vor dem zugehörigen App-Deploy separat über `npm run db:migrate` ausführen. `DATABASE_MIGRATION_URL` nur in der kurzlebigen Migrationsumgebung setzen. Mit `DATABASE_REQUIRE_TLS=true` gilt dort dieselbe Zertifikatsprüfung. Explizite SQL-Migrationen unter `migrations/` nach ihrem eigenen Ablauf anwenden.

### Zwei-Faktor-Anmeldung für den Vorstand

Der Vorstand verwendet weiterhin denselben Benutzernamen und dasselbe Passwort. Jedes Mitglied erhält einen eigenen zufälligen Einrichtungsschlüssel für seine Authenticator-App. Die App erzeugt sechsstellige Zeitcodes mit SHA-1 und 30 Sekunden Gültigkeitsintervall. Bereits verwendete Codes werden pro Einrichtungsschlüssel abgewiesen.

**Aktivierung bei Nodion**

1. [Migration für die Zwei-Faktor-Anmeldung](migrations/003-admin-totp.sql) als Datenbankbetreiber anwenden. Sie gibt der bestehenden App-Rolle Zugriff auf die Tabelle zur Erkennung bereits verwendeter Codes.
2. Pro Person einmal den folgenden Block in der lokalen Windows PowerShell ausführen. Er legt einen neuen zufälligen Schlüssel mit 32 Base32-Zeichen in die Zwischenablage. Jede Person trägt ihren Schlüssel in ihrer Authenticator-App unter einem Namen wie **VAM09 Vorstand** als zeitbasierten Schlüssel ein. Schlüssel über den Passwortmanager des Vereins oder einen anderen geschützten Kanal bereitstellen.

   ```powershell
   $kuhAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
   $kuhRandom = New-Object byte[] 32
   $kuhRng = [Security.Cryptography.RandomNumberGenerator]::Create()
   $kuhRng.GetBytes($kuhRandom)
   $kuhRng.Dispose()
   -join ($kuhRandom | ForEach-Object { $kuhAlphabet[$_ -band 31] }) | Set-Clipboard
   ```

3. Alle Einrichtungsschlüssel kommagetrennt als `ADMIN_TOTP_SECRETS` in Nodion speichern. **Secret** anhaken und **Build** frei lassen. Außerdem `ADMIN_TOTP_REQUIRED=true` für die Laufzeit setzen. Die App-Version mit Zwei-Faktor-Unterstützung muss für diesen Schritt bereits ausgerollt sein. Danach neu deployen und die Anmeldung mit den eingerichteten Geräten prüfen.
4. Eine Kopie der Einrichtungsschlüssel und ihrer Zuordnung im geschützten Passwortmanager des Vereins hinterlegen. Bei Geräteverlust oder Ausscheiden den betreffenden Schlüssel entfernen oder ersetzen und neu deployen. Änderungen an der Liste beenden alle laufenden Admin-Sitzungen. Die Sicherheitskopie ermöglicht dem Betreiber auch die Einrichtung eines Ersatzgeräts.

Die Vier- und Acht-Stunden-Fristen und der sofortige serverseitige Logout gelten weiterhin. Bei `ADMIN_TOTP_REQUIRED=true` führt eine fehlende Schlüsselliste zu einem Startfehler. Für einen Rückbau oder eine Wiederherstellung aus einem älteren Stand die Zugangsdaten zusammen mit der passenden Datenbanksicherung verwalten.

### Alter Render-Blueprint

Der Render-Blueprint legt einen kostenlosen Webdienst und eine kostenlose, nur intern erreichbare PostgreSQL-Datenbank in Frankfurt an. Die Datenbank übersteht Neustarts und Deployments, läuft aber 30 Tage nach der Erstellung ab. Vor Ablauf die Buchungsdaten sichern und bei Bedarf zu einer dauerhaft verfügbaren PostgreSQL-Datenbank umziehen.

Im Render-Dashboard den Blueprint aus dem GitHub-Repository und dem gewünschten Branch auswählen. Render hinterlegt die Datenbankverbindung als `DATABASE_URL` und erzeugt `ADMIN_PASSWORD` und `SESSION_KEY`. Der Benutzername für die Buchungsverwaltung lautet standardmäßig `vam09-vorstand` und kann über die optionale Variable `ADMIN_USERNAME` geändert werden. Das Passwort für die Buchungsverwaltung steht auf der Environment-Seite des Webdienstes und kann dort durch ein eigenes Passwort mit mindestens 24 Zeichen ersetzt werden. Nach einer Änderung von Benutzername oder Passwort müssen sich alle Admins neu anmelden. Die Website verwendet die von Render gesetzte öffentliche URL. Nach Leerlauf kann der erste Seitenaufruf länger dauern.

| Optionale Variable | Wirkung |
| --- | --- |
| `RESEND_API_KEY` und `BOOKING_FROM` | Optionale Startwerte für E-Mail-Bestätigungen. |
| `PAYPAL_ME` | Optionaler Startwert für den PayPal.Me-Namen des Vereins. |
| `PUBLIC_URL` | Außerhalb von Render die öffentliche URL des Dienstes angeben. |

Unter „Zahlung und E-Mail“ in der Buchungsverwaltung können der Vorstand PayPal.Me und Bestätigungs-E-Mails einrichten, einzeln ein- oder ausschalten und eine Test-E-Mail senden. Für E-Mails werden eine bei Resend verifizierte Absenderadresse und ein API-Schlüssel benötigt. Der Schlüssel wird verschlüsselt gespeichert und erscheint nach dem Speichern nicht mehr im Formular. Mit einem separaten `MAIL_SETTINGS_KEY` bleibt der gespeicherte Resend-Schlüssel auch bei einem späteren Wechsel von `SESSION_KEY` lesbar. Bei aktivem PayPal.Me erscheint nach der Buchung ein Zahlungslink mit Betrag. Der Vorstand gleicht eingegangene Zahlungen anhand der Buchungsnummer ab und markiert sie als bezahlt. Erstattungen erfolgen direkt beim Zahlungsanbieter.

**Mail-Schlüssel bei Nodion trennen.** Zuerst eine Version ausrollen, die `MAIL_SETTINGS_KEY` unterstützt. Anschließend 32 zufällige Bytes im Base64url-Format als eigenständige Nodion-Secret-Variable speichern. Den bisherigen `SESSION_KEY` dabei beibehalten, damit der Server den alten Mail-Schlüssel beim nächsten Start lesen und neu verschlüsseln kann. Nach dem Deploy den regulären Mailversand prüfen. Erst danach den Sitzungsschlüssel bei Bedarf getrennt wechseln. Den Mail-Verschlüsselungsschlüssel für den Wiederherstellungsfall im vorgesehenen Secret-Speicher sichern. Bei einem älteren Backup aus der Zeit vor dem Umstieg wird für den damaligen verschlüsselten Wert noch der damalige Sitzungsschlüssel oder eine erneute Einrichtung von Resend benötigt.

Für die manuelle Freigabe zuerst die verifizierte Absenderadresse und einen Resend-Schlüssel mit Sendeberechtigung speichern, den E-Mail-Versand einschalten und eine Test-E-Mail senden. Anschließend unter „Buchungsfreigabe“ die Vereinsadresse für neue Anfragen hinterlegen und „Buchungen erst nach Zusage bestätigen“ aktivieren. Die Zeiten bleiben bis zur Entscheidung vorgemerkt. Die Vereins-E-Mail enthält einen PDF-Anfragebeleg und den Button „Buchung zusagen“. Er öffnet die gezielte Bestätigungsansicht. Nach der Anmeldung speichert erst „Buchung verbindlich zusagen“ die Zusage und verschickt die Bestätigung mit einem gegebenenfalls aktivierten PayPal-Link. Eine Absage verschickt eine Nachricht und gibt die Zeiten wieder frei. Sollte ein Versand fehlschlagen, kann die E-Mail in der Verwaltung erneut gesendet werden.

Mit `BOOKING_REMINDERS_ENABLED=true` erhält die hinterlegte Vereinsadresse in der Produktionsumgebung eine Sammelmail, wenn Buchungsanfragen offen sind. Die Mail nennt die Anzahl und verlinkt auf „Offene Anfragen“. Wenn Widerrufe seit mindestens sieben Tagen offen sind, erhält dieselbe Adresse eine separate Sammelmail mit der Anzahl und einem direkten Link zur Widerrufsliste. Nach erfolgreicher Übergabe an Resend verschickt der Server je Liste frühestens 24 Stunden später eine weitere Erinnerung. Die Funktion nur beim aktuell genutzten Hostingdienst aktivieren. Regulärer Mailversand und die öffentliche URL müssen eingerichtet sein.

Zusage, Absage, Storno und Zahlungsbestätigung erhalten mit der Statusänderung einen Versandauftrag. Wenn der Maildienst den Auftrag nicht annimmt, versucht die Anwendung den Versand erneut. Im Dashboard ist ein wartender Versand separat gekennzeichnet. Nach 23 Stunden endet der automatische Wiederholungszeitraum. Über die Buchungsverwaltung kann der Vorstand den Versand erneut anstoßen.

Unter **Logs** der Nodion-Anwendung nach `vam09.audit` filtern, um fehlgeschlagene Anmeldungen und Änderungen von Buchungs- oder Zahlungsstatus nachzuvollziehen. Die Zeitstempel stehen in UTC. Bei Buchungsaktionen wird die Referenz aus dem Buchungsbeleg protokolliert.

Bestätigungs-E-Mails enthalten einen PDF-Buchungsbeleg. Der Kalender entfernt Namen und E-Mail-Adressen einen Kalendermonat nach Terminende beim Serverstart und anschließend stündlich. Buchungsnummer, Termin, Betrag und Status bleiben für die Zuordnung der Zahlungen erhalten. Für Aufbewahrung und Löschung von Abrechnungsunterlagen, versandten E-Mails und Sicherungskopien ist der Verein zuständig.

Zum Testen ohne eigene Absenderdomain den Resend-Schlüssel im Admin-Bereich speichern und bei der Test-E-Mail den Resend-Testabsender auswählen. Als Empfänger die E-Mail-Adresse des Resend-Kontos eintragen. Der Test schickt einen PDF-Musterbeleg und legt keine Buchung an. Der Versand von regulären Bestätigungen kann dabei ausgeschaltet bleiben.

Vor Öffnung des Kalenders für echte Buchungen die Rechtstexte mit den tatsächlichen Anbietern und Vereinsdaten vervollständigen. In der Monatsübersicht kann der Vorstand jeden Tag anklicken. Unter „Zeitfenster verwalten“ sind Freigaben und Sperren für einen Tag oder einen Datumsbereich mit ausgewählten Wochentagen möglich. Eine Sperre erfasst freie Stunden. Eine Stornierung gibt den gebuchten Zeitraum wieder frei. Die buchende Person wird vom Vorstand über eine Stornierung informiert.

Für den Regelbetrieb die vollständige Geschäftsanschrift und die Vereinsregisternummer ergänzen. Außerdem die Zahlungsbedingungen, das für die Raumangebote geltende Widerrufsrecht, die Form der Vertragsbestätigung und gegebenenfalls die elektronische Widerrufsfunktion fachlich prüfen. Bei zusätzlichen externen Einbettungen oder Analysewerkzeugen den Cookie-Hinweis und die Einwilligung vor Aktivierung prüfen.
