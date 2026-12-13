Canned answers for the e2e name translator (SPOOLROOM_TRANSLATE_FAKE). `e2e/start-server.mjs` writes
`<sha256 of the name>.json` for each entry in `answers.json` (name -> English title) into the throwaway
data folder, so the e2e server translates exactly these names and never calls Claude. Fictional data.
