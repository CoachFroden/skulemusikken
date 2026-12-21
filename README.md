# Skulemusikken

En enkel, mobiltilpasset oversiktsapp for Samnanger skulemusikklag.

## Første mål

Appen skal gjøre det raskt å se:

- neste øving/aktivitet
- hvem som har vakt i Hovedkorps, Juniorkorps og Aspirantkorps
- hvem fra styret som har styrevakt
- terminliste
- viktig informasjon som må være lett å finne igjen

## Faste øvingstider

- **Hovedkorps:** torsdag 17:30–19:45
- **Juniorkorps:** torsdag 17:00–18:30
- **Aspirantkorps:** torsdag 17:30–18:30

## Personvern

Repoet er per nå offentlig. Personnavn fra vaktlister skal derfor ikke legges inn i kildekoden. Før vi legger inn den faktiske vaktlisten bør repoet gjøres privat, eller persondata flyttes til en privat datakilde/backend.

## Struktur

Første versjon er en statisk webapp som kan utvides trinnvis. Data er skilt fra visningen slik at vi senere kan koble på Firebase, Tutti-kalender, varsler og import av terminlister uten å bygge appen på nytt.


## Import av terminliste (Excel)

1. Publiser regelendringen for `/apps/skulemusikken/schedule/{seasonId}` i Firestore. Behold øvrige regler i det delte Firebase-prosjektet.
2. Logg inn som bruker med `role: "admin"` under `apps/skulemusikken/members/{uid}`.
3. Velg **Importer terminliste (Excel)**, velg .xlsx-filen og kontroller semester, år, datoer og avvik.
4. Godkjenn forhåndsvisningen. Eksisterende vaktnavn beholdes som standard; valgfri overskriving oppdaterer bare utfylte felter.
5. Importen erstatter kommende aktiviteter i valgt semester med de valgte radene, beholder tidligere datoer og sletter ikke vaktdokumenter.

Importen leser skulemusikklagets publiserte Excel-oppsett med semesteroverskrifter, månedsrader, aktivitet i C/E/G, ordinære vakter i D/F/H/I og arrangementvakter/komité/mat i L–O. Dato fra hovedlisten (B) sammenlignes med vaktlisten (K). Filen behandles i nettleseren; den lastes ikke opp. Bruk en moderne nettleser (Chrome eller Edge hvis .xlsx-filen ikke kan åpnes). Bare dato, type, tittel, tid og offentlig informasjon lagres i `schedule`. Private vaktopplysninger lagres fortsatt i `duties`.

Forhåndsvisningen viser kildeavvik, og dato/kategori/tittel/tid/offentlig informasjon kan rettes før lagring. Nye rader med ukjent dato kan lagres som udaterte arrangementer. Øvinger må ha gyldig dato. Kalenderen er offentlig som før; kun medlemmer får se vakter, og kun administratorer kan importere offentlig kalender.
