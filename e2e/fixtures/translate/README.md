Canned answers for the e2e name translator (SPOOLROOM_TRANSLATE_FAKE). `e2e/start-server.mjs` writes
`<sha256 of the name>.json` for each entry in `answers.json` (name -> English title) into the throwaway
data folder, so the e2e server translates these names, takes any other name in Latin letters as English already, and never calls Claude. Fictional data.
