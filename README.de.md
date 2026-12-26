<p align="center">
  <img src="assets/evtivity-logo.svg" alt="EVtivity" width="80" height="80" />
</p>

<h1 align="center">EVtivity CSMS</h1>

<p align="center">
  <a href="https://github.com/EVtivity/evtivity-csms/releases/latest"><img src="https://img.shields.io/github/v/release/EVtivity/evtivity-csms?label=Release&color=4ade80" alt="Release" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml"><img src="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FEVtivity%2Fevtivity-csms%2Fbadges%2Fcoverage.json" alt="Coverage" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/blob/main/LICENSE.md"><img src="https://img.shields.io/badge/License-BUSL--1.1-blue.svg" alt="License: BUSL-1.1" /></a>
  <img src="https://img.shields.io/badge/TypeScript-7.x-3178C6.svg" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D26-339933.svg" alt="Node.js" />
  <img src="https://img.shields.io/badge/OCPP-1.6%20%7C%202.0.1%20%7C%202.1-4ade80.svg" alt="OCPP" />
  <img src="https://img.shields.io/badge/OCPI-2.2.1%20%7C%202.3.0-4ade80.svg" alt="OCPI" />
</p>

<p align="center">
  <a href="https://evtivity.com"><img src="https://img.shields.io/badge/Website-evtivity.com-4ade80" alt="Website" /></a>
  <a href="https://discord.gg/kKdJxFRksz"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white" alt="Discord" /></a>
  <a href="https://www.linkedin.com/company/evtivity"><img src="https://img.shields.io/badge/LinkedIn-EVtivity-0A66C2?logo=linkedin&logoColor=white" alt="LinkedIn" /></a>
  <a href="https://x.com/EVtivity"><img src="https://img.shields.io/badge/X-%40EVtivity-000000?logo=x&logoColor=white" alt="X" /></a>
  <a href="https://www.youtube.com/@evtivity"><img src="https://img.shields.io/badge/YouTube-%40evtivity-FF0000?logo=youtube&logoColor=white" alt="YouTube" /></a>
  <a href="https://www.instagram.com/evtivity"><img src="https://img.shields.io/badge/Instagram-evtivity-E4405F?logo=instagram&logoColor=white" alt="Instagram" /></a>
  <a href="https://www.reddit.com/r/EVtivity"><img src="https://img.shields.io/badge/Reddit-r%2FEVtivity-FF4500?logo=reddit&logoColor=white" alt="Reddit" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <strong>Deutsch</strong> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.zh.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a>
</p>

EVtivity ist eine KI-gestützte Plattform für das Laden von Elektrofahrzeugen. Ihr Kern ist ein OCPP-1.6-, 2.0.1- und 2.1-konformes Charging Station Management System (CSMS) für EV-Ladeinfrastruktur. Es übernimmt die Echtzeit-WebSocket-Kommunikation mit Ladestationen, OCPI-2.2.1/2.3.0-Roaming, ISO 15118 Plug and Charge, eine REST-API für Betreiber und zwei React-Frontends für Betreiber und Fahrer.

KI ist in das Betreiber-Dashboard integriert. Der KI-Assistent beantwortet Fragen zu Stationen, Ladevorgängen, Umsatz und Betrieb, liest Anhänge wie das Foto eines Ladestationsdisplays, eine PDF-Datei oder ein Log und schlägt Änderungen vor, die erst nach Bestätigung durch den Betreiber ausgeführt werden. Die Support-Unterstützung entwirft Antworten auf Supportfälle in der Sprache des Fahrers. Beide arbeiten mit Anthropic, OpenAI, Gemini oder DeepSeek, und Geheimnisse und personenbezogene Daten werden maskiert, bevor sie das Modell erreichen.

## Architektur

```mermaid
graph TB
    subgraph Frontends
        CSMS[CSMS]
        Portal[Driver and Guest Charging Portal]
    end

    subgraph Backend Services
        API[REST API]
        OCPP[OCPP Server]
        OCPI[OCPI Server]
        Worker[Worker]
    end

    subgraph Data
        DB[(PostgreSQL)]
        Redis[(Redis)]
    end

    subgraph External
        Stations[Charging Stations]
        Partners[OCPI Partners]
    end

    CSMS -->|REST| API
    Portal -->|REST| API
    API <-->|pub/sub| Redis
    OCPP <-->|pub/sub| Redis
    OCPI <-->|pub/sub| Redis
    Worker --> DB
    Worker --> Redis
    API --> DB
    OCPP --> DB
    OCPI --> DB
    Stations -->|OCPP 1.6/2.0.1/2.1| OCPP
    Partners <-->|OCPI 2.2.1/2.3.0| OCPI
```

## Funktionsübersicht

### KI-gestützter Betrieb

| Funktion                         | Beschreibung                                                                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KI-Assistent                     | Fragen zu Stationen, Ladevorgängen, Umsatz und Betrieb in natürlicher Sprache. Antworten werden gestreamt, Unterhaltungen bleiben mit Suche, Umbenennen und Löschen erhalten                            |
| Bild- und Dateianalyse           | Bilder (etwa das Foto eines Ladestationsdisplays), PDF-, CSV-, Text-, Log- und JSON-Dateien anhängen                                                                                                    |
| Bestätigte Änderungen            | Der Assistent liest Daten über API-Tools. Eine vorgeschlagene Änderung zeigt eine Bestätigungskarte und läuft erst nach Bestätigung durch den Betreiber                                                 |
| Automatische Analysen            | Ursachenhinweise zu Problemen mit Stationen, Ladevorgängen und Autorisierungen, für die Standorte und Stationen Ihrer Wahl                                                                              |
| Support-Unterstützung            | Entwirft Antworten auf Supportfälle in der Sprache des Fahrers und interne Notizen in der des Betreibers, mit den gelesenen Quellen                                                                     |
| Anbieterwahl                     | Anthropic, OpenAI, Google Gemini oder DeepSeek, pro Bereich oder pro Benutzer, mit einer Aufwandsstufe                                                                                                  |
| Maskierung und Schutzmechanismen | Geheimnisse und personenbezogene Daten werden in Tool-Ergebnissen maskiert, bevor sie das Modell erreichen. Einstellungen, Geheimnisse, Benutzer, Zahlungen und Stationssicherheit bleiben unerreichbar |
| Fünf Sprachen                    | Antwortet in der Sprache des Betreibers: Englisch, Deutsch, Spanisch, vereinfachtes und traditionelles Chinesisch                                                                                       |
| Limits und Audit                 | Ratenlimits pro Benutzer und pro Standort, ein tägliches Token-Budget pro Benutzer und Audit-Einträge für Änderungen über den Assistenten                                                               |

### OCPP-Konformität

| Funktion               | Beschreibung                                                                                                                                                |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protokollunterstützung | OCPP 1.6, 2.0.1 und 2.1 mit gleichzeitigem Multi-Version-Betrieb                                                                                            |
| Security Profiles      | SP0 bis SP3, einschließlich mTLS-Client-Zertifikat-Authentifizierung                                                                                        |
| Fernsteuerung          | Sitzungen starten/stoppen, Reset, Stecker entriegeln, Ladeprofil setzen                                                                                     |
| Lokale Autorisierung   | Stationsbezogene Autorisierungslisten mit betreiberseitig verwaltetem Push-Sync                                                                             |
| Reservierungen         | Reservierung auf EVSE-Ebene mit Ablaufüberwachung und Fahrerbenachrichtigung                                                                                |
| Stationsmeldungen      | Acht zustandsspezifische Vorlagen (verfügbar, belegt, reserviert, ladend, pausiert, entladend, fehlerhaft, nicht verfügbar) per SetDisplayMessage gerendert |
| Plug and Charge        | ISO-15118-PKI mit Hubject-OPCP- und manuellen Zertifikatsanbietern                                                                                          |

### Stationsverwaltung

| Funktion                | Beschreibung                                                                                                                                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mehrstandort-Hierarchie | Standorte, Stationen, EVSEs und Stecker mit standortbezogener Zugriffssteuerung pro Betreiber                                                                                                                                            |
| Echtzeit-Monitoring     | Live-Steckerstatus, Sitzungsaktivität und Zählerwerte über Server-Sent Events                                                                                                                                                            |
| Stationsbilder          | Pro Station hochladen, taggen und mit dem Flag „für Fahrer sichtbar" veröffentlichen                                                                                                                                                     |
| Firmware-Verwaltung     | Netzwerkweite Firmware-Kampagnen mit stationsweiser Planung und Statusverfolgung                                                                                                                                                         |
| Konfiguration           | Konfigurationsvorlagen mit stationsweiser Driftermittlung und Massenanwendung                                                                                                                                                            |
| Stations-Metriken       | NEVI-Uptime-Compliance, ChargeX-KPIs, Auslastungs- und Fehlerquotenberichte                                                                                                                                                              |
| Popular Times           | Sitzungs-Heatmap nach Tag und Stunde pro Station                                                                                                                                                                                         |
| Ferndiagnose            | Statusmeldungen auslösen, Diagnosedaten abrufen, Fehlerzustände zurücksetzen                                                                                                                                                             |
| Standort-Wartung        | Einmalige oder sofortige Wartungsfenster planen, die Stationen offline nehmen, überlappende Reservierungen stornieren, aktive Sitzungen optional mit Fahrerbenachrichtigung stoppen und ein Wartungs-Badge in der Standortliste anzeigen |
| Standort-Layout         | Eine 3D- und 2D-Darstellung jedes Standorts (Parkplatz, Büro oder Handel, Straßenrand, Betriebshof oder benutzerdefiniert) mit Live-Stationsstatus und einer Wiedergabe jedes Tages der letzten 90 Tage                                  |
| Mobilfunkanbindung      | SIM-Status, Datensitzungen und SIM-Warnungen von Hologram oder 1NCE, die Signalstufe des Modems, die wahrscheinliche Ursache jeder Verbindungstrennung und ein Zurücksetzen des Mobilfunknetzes                                          |
| SIM-Bestand             | Ein Datensatz pro SIM mit CSV-Import und -Export, Zuordnungen zu Stationen und Zuordnungsverlauf                                                                                                                                         |
| Datentarife             | Sätze von OCPP-Einstellungen für WLAN oder Kabel und für Mobilfunk pro Station oder Standort, mit WebSocket-Komprimierung, um den mobilen Datenverbrauch niedrig zu halten                                                               |

### Lastmanagement

| Funktion               | Beschreibung                                                                                                                                                                                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lastmanagement         | Standortweites Leistungsbudget mit Gleichverteilungs- und prioritätsbasierter Zuweisung                                                                                                                                                                                      |
| Ladeprofile            | OCPP-Ladeprofil-Auslieferung mit Unterstützung für Composite-Schedules                                                                                                                                                                                                       |
| Routenbasiertes Laden  | Plant jedes Flottenfahrzeug an einem Betriebshof nach seiner Abfahrtszeit und benötigten Energie, innerhalb der Grenzen von Verteilern, Stromkreisen und Phasen, die günstigsten Stunden zuerst, mit einer Ansicht Flottenbereitschaft und Benachrichtigungen bei Gefährdung |
| Busdepot-Schnittstelle | WebSocket-Schnittstelle nach VDV 463 1.1.0 für Betriebshofmanagementsysteme und ITCS: Ladeanforderungen kommen herein, Live-Ladeinformationen und der vorhergesagte Ladezustand gehen hinaus                                                                                 |
| Leerlauferkennung      | Mehrsignal-Leerlauferkennung (chargingState, Leistungsmesser, Status) mit Karenzzeit                                                                                                                                                                                         |
| V2G                    | Vehicle-to-Grid-Entlade-Statusverfolgung über OCPP-2.1-chargingState                                                                                                                                                                                                         |

### Abrechnung und Zahlungen

| Funktion                            | Beschreibung                                                                                                                                                           |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tarif-Engine                        | Pauschal-, Tageszeit-, Wochentags-, Saison-, Feiertags- und Energieschwellen-Tarife                                                                                    |
| Tarif-Zuordnung                     | Tarifgruppen-Zuweisung auf Fahrer-, Flotten-, Stations- und Standortebene mit Prioritätsauflösung                                                                      |
| Split-Abrechnung                    | Kostenverfolgung pro Segment, wenn der Tarif während einer Sitzung wechselt                                                                                            |
| Leerlauf- und Reservierungsgebühren | Minutengenaue Leerlaufgebühr mit Karenzzeit und minutengenaue Reservierungsgebühr                                                                                      |
| Mehrwährungsfähig                   | 10 Währungen mit Intl.NumberFormat-Formatierung                                                                                                                        |
| Zahlungsabwicklung                  | Vorautorisierung, Capture, Teil- und Vollerstattungen mit Stripe und Adyen                                                                                             |
| Gast-Laden                          | Karten-Zahlung für nicht authentifizierte Fahrer per QR-Code                                                                                                           |
| Zahlungsterminals                   | Kartenleser an der Ladestation, gesteuert über die Cloud des Terminalanbieters. Simulierter Anbieter und ID TECH. ID TECH ist im Produktivbetrieb noch nicht verfügbar |
| Rechnungsstellung                   | Sitzungsbelege, Monatsabrechnungen und Umsatzreconciliation                                                                                                            |
| Zahlungsdetails auf Rechnungen      | Bankverbindung, ein Verwendungszweck und ein EPC-QR-Code auf EUR-Rechnungen                                                                                            |

### Roaming

| Funktion                   | Beschreibung                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------- |
| OCPI 2.2.1 / 2.3.0         | CPO- und eMSP-Rollen mit Unterstützung beider Versionen                                 |
| Partner-Verwaltung         | Credential-Austausch, Endpunkt-Registrierung und Verbindungs-Statusüberwachung          |
| Standortveröffentlichung   | Pro-Standort-Veröffentlichungssteuerung mit partnerbezogenen Sichtbarkeitseinstellungen |
| Freigabe von Partnerrollen | Ein neuer OCPI-Partner erhält keine Rolle, bis der Betreiber eine freigibt              |
| CDR-Erzeugung              | Automatische Erstellung von Charge Detail Records und Push an eMSP-Partner              |
| Token-Autorisierung        | Echtzeit- und Offline-Autorisierung externer Fahrer-Tokens                              |
| Remote-Befehle             | CPO-Befehlsempfänger (START_SESSION, STOP_SESSION, RESERVE_NOW, UNLOCK_CONNECTOR)       |
| Roaming-Stationssuche      | Browsing und Suche in Partnernetzen über das Fahrer-Portal                              |

### Fahrer-Erlebnis

| Funktion                  | Beschreibung                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------- |
| Fahrer-Portal             | Mobile-first Webportal mit QR-Code-Scan, Sitzungsverwaltung und Verlauf                |
| Stationssuche in der Nähe | Standortbezogene Suche mit Kartenansicht und Echtzeit-Verfügbarkeit                    |
| Gast-Laden                | Ladevorgang ohne Konto mit Stripe-Zahlung an der Station                               |
| Aktivitäts-Dashboard      | Monatliche Ladezusammenfassung mit Energie, Kosten und geschätzten Meilen pro Fahrzeug |
| Monatsabrechnungen        | Pro Kalendermonat verfügbare itemisierte Abrechnungen                                  |
| Favoriten                 | Häufig genutzte Stationen speichern und schnell aufrufen                               |
| Flottenverwaltung         | Gruppierung mit flottenspezifischer Preisgestaltung und Token-Zuweisung                |
| Fahrzeugverwaltung        | Fahrzeugprofile zur Energie-zu-Meilen-Schätzung auf Basis realer Effizienzwerte        |
| RFID-Self-Service         | Fahrer fügen RFID-Karten im Portal selbst hinzu und verwalten sie                      |
| Avatare                   | Fahrer und Betreiber erstellen einen generierten Avatar oder laden ein Foto hoch       |
| In-App-Benachrichtigungen | Echtzeit-Glockensymbol mit Verlaufs-Drawer und Kanal-Präferenzen                       |
| Support-Tickets           | Tickets mit Sitzungs-Verknüpfung, Erstattungsaktionen und S3-Dateianhängen             |
| Benachrichtigungen        | E-Mail und SMS für Sitzungs-, Zahlungs-, Reservierungs- und Support-Ereignisse         |

### Nachhaltigkeit

| Funktion               | Beschreibung                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| CO2-Tracking           | CO2-Einsparung pro Sitzung berechnet aus EPA eGRID und regionalen Netz-Intensitätsdaten von Ember |
| Standort-CO2-Regionen  | Pro Standort eine CO2-Intensitätsregion aus 60 vorinstallierten regionalen Faktoren zuweisen      |
| Dashboard-Integration  | CO2-Statistikkarte auf dem Betreiber-Dashboard mit Tag-zu-Tag-Trend                               |
| Sitzungs-Anzeige       | CO2-Spalte in Sitzungs-Tabellen und Detailseiten für Betreiber und Fahrer                         |
| Nachhaltigkeitsbericht | Monatlicher Trend, Standortaufschlüsselung, Baum-Äquivalent und CSV-Export                        |
| Portal-Integration     | CO2-Auswirkung auf Sitzungsbelegen, Monatsabrechnungen und Aktivitätsseite                        |

### Sicherheit und Zugriff

| Funktion                      | Beschreibung                                                                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentifizierung             | JWT-basierte Authentifizierung mit rollenbasierter Zugriffssteuerung für Betreiber und Fahrer                                                                    |
| SAML-SSO                      | SAML-2.0-Single-Sign-On mit konfigurierbarem IdP, Auto-Provisionierung und Attribut-Mapping                                                                      |
| API-Keys                      | Langlebige API-Keys für programmatischen Zugriff, die den Standortzugriff des Erstellers erben                                                                   |
| Multi-Faktor-Auth             | TOTP-Authenticator-App, E-Mail-Code und SMS-Code als Optionen, Wiederherstellungscodes und verpflichtende MFA für alle Betreiber, ausgewählte Rollen oder Fahrer |
| Passkeys                      | Passkeys und FIDO2-Sicherheitsschlüssel als zweiter Faktor, optional mit Anmeldung ohne Passwort                                                                 |
| Passwortrichtlinie            | Eine Passwortrichtlinie für Betreiber und Fahrer, mit getrennten Sitzungsdauern                                                                                  |
| Sicherheitsbenachrichtigungen | Eine E-Mail- oder SMS-Benachrichtigung, wenn sich ein Anmeldefaktor, eine Telefonnummer oder eine E-Mail-Adresse ändert oder ein API-Schlüssel erstellt wird     |
| Standortzugriffskontrolle     | Pro-Betreiber-Standortzuweisung mit Default-Deny-Durchsetzung                                                                                                    |
| E-Mail-Verifizierung          | Kontoverifizierung bei Fahrer-Selbstregistrierung vor Portal-Zugriff                                                                                             |
| Bot-Schutz                    | Google reCAPTCHA v3 auf Betreiber- und Fahrer-Login                                                                                                              |
| Audit-Logs                    | Aktionsprotokoll für Compliance und Sicherheitsprüfungen                                                                                                         |

### Berichte und Analytik

| Funktion              | Beschreibung                                                                           |
| --------------------- | -------------------------------------------------------------------------------------- |
| Dashboards            | Echtzeit-Diagramme für Umsatz, Energie, Sitzungszahlen und Steckerstatus               |
| Anpassbares Dashboard | Jeder Benutzer ordnet die Live-Diagramme des Dashboards an und blendet sie aus         |
| Berichte              | 9 Berichtstypen, u. a. Energieverbrauch, Umsatz, Auslastung und Fehler                 |
| NEVI-Compliance       | Stations-Uptime-Tracking und ausgenommene Ausfallzeiten gemäß NEVI-Anforderungen       |
| Geplante Auslieferung | Automatisierte Berichtszustellung per E-Mail oder FTP nach konfigurierbaren Zeitplänen |

### Benachrichtigungen und Messaging

| Funktion                  | Beschreibung                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Ereignisgesteuerte Alerts | 41 konfigurierbare OCPP-Ereignistypen mit Empfänger, Kanal und Vorlage pro Ereignis                                       |
| Fahrer-Benachrichtigungen | Sitzungs-, Zahlungs-, Reservierungs- und Support-Benachrichtigungen pro Fahrer                                            |
| Kanäle                    | E-Mail (SMTP), SMS (Twilio), Webhook und In-App-Zustellung                                                                |
| Signierte Webhooks        | Ausgehende Webhooks tragen einen `X-EVtivity-Signature`-Header, der mit einem generierten Signaturschlüssel erstellt wird |
| Vorlagen-Editor           | WYSIWYG-E-Mail-Editor mit Drag-and-Drop-Variableneinfügung und Live-Vorschau                                              |
| E-Mail-Layout             | Konfigurierbare HTML-Wrapper-Vorlage für alle ausgehenden E-Mails                                                         |
| Benachrichtigungsverlauf  | Zustellprotokoll mit E-Mail-Vorschau und Inline-Ansicht für SMS/Push                                                      |

### Deployment und Betrieb

| Funktion               | Beschreibung                                                                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployment-Optionen    | Docker Compose, Kubernetes-Helm-Chart (Istio/Envoy Gateway) und AWS CDK (ECS)                                                                   |
| Horizontale Skalierung | Zustandslose Dienste mit Redis-basiertem OCPP-Verbindungs-Register über Pods hinweg                                                             |
| Auto-Scaling           | Kubernetes-HPA für API und OCPP mit WebSocket-fähiger Scale-down-Stabilisierung                                                                 |
| Rate-Limiting          | Konfigurierbares globales und endpunktbasiertes Rate-Limiting mit separaten Auth-Limits                                                         |
| Observability          | Prometheus-Metriken, Grafana-Dashboards, Loki-Log-Aggregation                                                                                   |
| Dateispeicher          | Amazon S3 oder ein S3-kompatibler Anbieter wie MinIO oder Wasabi                                                                                |
| Datenaufbewahrung      | Aufbewahrung von Logs, Messwerten, Audit-Verlauf und KI-Daten, im Dashboard eingestellt                                                         |
| Systeminformationen    | Version und Einstellungen jedes Prozesses, mit Suche und einem Abschnittsfilter                                                                 |
| Konformitäts-Tests     | Integrierter OCTT-Testrunner für CSMS-SUT (OCPP 2.1, 2.0.1 und 1.6) und Ladestations-SUT (OCPP 2.1 und 1.6) mit Dashboard und Modul-Ergebnissen |
| Mehrsprachige UI       | 5 Sprachen: Englisch, Deutsch, Spanisch, vereinfachtes und traditionelles Chinesisch                                                            |
| Responsive Filter      | Filtersteuerung klappt auf Tablet und Mobil in ein Dropdown für alle Listenseiten ein                                                           |
| Server-Down-Seite      | Freundliche Fehlerseite mit Retry bei unerreichbarer API in CSMS und Portal                                                                     |
| Release-Management     | Kanäle Stable, Alpha und Beta. Jedes Stable-Release hebt Helm-Chart und AWS-CDK-App auf seine Version                                           |

## Deployment

| Option                | Einsatz                                               | Quelle                                                                        | Anleitung                                                                     |
| --------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Docker Compose        | Lokale Entwicklung und Installationen auf einem Host  | `docker-compose.yml` in diesem Repository                                     | [Docker Compose](https://www.evtivity.com/de/docs/deployment/docker-compose/) |
| Kubernetes-Helm-Chart | Produktion auf Kubernetes (Istio oder Envoy Gateway)  | [EVtivity/evtivity-csms-helm](https://github.com/EVtivity/evtivity-csms-helm) | [Helm-Chart](https://www.evtivity.com/de/docs/deployment/helm-chart/)         |
| AWS CDK               | Produktion auf AWS (ECS Fargate, Aurora, ElastiCache) | [EVtivity/evtivity-csms-cdk](https://github.com/EVtivity/evtivity-csms-cdk)   | [AWS](https://www.evtivity.com/de/docs/deployment/aws/)                       |

Helm-Chart und AWS-CDK-App folgen nur Stable-Releases. Jedes Stable-Release hebt beide auf seine Version.

### Dienst-Endpunkte

Mit dem Helm-Chart wird jeder Dienst über eine eigene Subdomain via Gateway API bereitgestellt:

| Dienst             | URL                                | Public Port | Internal Port |
| ------------------ | ---------------------------------- | ----------- | ------------- |
| CSMS-Dashboard     | https://csms.your-domain.com       | 443         | 80            |
| Fahrer-Portal      | https://portal.your-domain.com     | 443         | 80            |
| REST API           | https://api.your-domain.com        | 443         | 3001          |
| OCPP-WebSocket     | wss://ocpp.your-domain.com         | 443         | 8080          |
| OCPP-WebSocket TLS | wss://\<load-balancer-ip\>         | 8443        | 8443          |
| OCPI-Server        | https://ocpi.your-domain.com       | 443         | 3002          |
| Grafana            | https://grafana.your-domain.com    | 443         | 3000          |
| Prometheus         | https://prometheus.your-domain.com | 443         | 9090          |
| API-Dokumentation  | https://api.your-domain.com/docs   | 443         | 3001          |

Alle Hostnamen teilen sich eine einzige Load-Balancer-IP. DNS-Einträge für jeden Hostnamen müssen auf diese IP zeigen. OCPP TLS (Port 8443) wird als separater `LoadBalancer`-Dienst für direkte Stationsverbindungen mit Security Profile 3 (mTLS) bereitgestellt.

## Skills

[EVtivity Agent Skills](https://github.com/EVtivity/evtivity-skills) bringen Ihrem KI-Coding-Agenten bei, mit EVtivity zu arbeiten. Sie folgen dem offenen Standard [Agent Skills](https://agentskills.io), daher funktionieren dieselben Skills in Claude Code, Codex, GitHub Copilot, Gemini CLI, Cursor und weiteren Agenten.

| Skill                       | Hilft Ihnen                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| `evtivity-getting-started`  | EVtivity lokal mit Docker installieren, starten und sich anmelden                         |
| `evtivity-deployment`       | Mit Docker Compose, Helm oder AWS CDK bereitstellen und aktualisieren                     |
| `evtivity-configuration`    | Umgebungsvariablen, Secrets, Anmeldung, Datenbank und Stationssicherheit einstellen       |
| `evtivity-csms`             | Das Dashboard bedienen: Standorte, Stationen, Sitzungen, Fahrer, Benutzer, Berichte       |
| `evtivity-billing`          | Preise festlegen, Stripe oder Adyen anbinden, erstatten, Rechnungen stellen               |
| `evtivity-energy`           | Standortleistung begrenzen und verteilen, Ladeprofile, Flottenabfahrten                   |
| `evtivity-local-controller` | Ein Standort-Gateway betreiben, das bei Ausfällen weiterladen lässt                       |
| `evtivity-portal`           | Das Fahrerportal nutzen: Station finden, laden, bezahlen, Karten verwalten                |
| `evtivity-mobile-app`       | Die mobile Fahrer-App bauen, mit eigener Marke versehen und veröffentlichen               |
| `evtivity-integrations`     | Webhooks, KI-Agenten (MCP-Server) und SIM-Anbieter anbinden                               |
| `evtivity-api`              | Die REST-API aufrufen: API-Schlüssel, Fehlercodes, OCPP-Befehlsrouten                     |
| `evtivity-simulator`        | Simulierte OCPP-1.6-, 2.0.1- und 2.1-Stationen und Ladevorgänge ausführen                 |
| `evtivity-conformance`      | OCPP-Befehle senden, Nachrichtenlogs lesen und OCTT-Konformitätstests ausführen           |
| `evtivity-troubleshoot`     | Einen fehlerhaften Dienst, eine Stationsverbindung oder eine Anmeldung finden und beheben |
| `evtivity-report-issue`     | Version und bereinigte Logs sammeln und ein GitHub-Issue entwerfen                        |

Für jeden Agenten installieren:

```bash
npx skills add EVtivity/evtivity-skills
```

Skill-Releases verwenden dieselben Tags wie EVtivity. Installieren Sie den Tag, der zu Ihrem Deployment passt. Pull Requests und Diskussionen zu neuen Skills sind willkommen.

## Lizenz

Copyright (c) 2025-2027 EVtivity. Alle Rechte vorbehalten.

Sie dürfen die Software für Ihren eigenen Betrieb herunterladen und ausführen. Sie dürfen die Software nicht kopieren, weiterverbreiten, zurückentwickeln oder als gehostetes oder SaaS-Produkt anbieten. Sie dürfen die Software nicht verkaufen oder anderen Personen den Zugriff in Rechnung stellen.

Vollständige Bedingungen siehe [LICENSE.md](LICENSE.md). Für Lizenzanfragen wenden Sie sich an evtivity@gmail.com.
