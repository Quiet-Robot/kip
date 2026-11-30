---
id: price-check
name: Price check
description: Look up what we charge for a service and show where the price came from.
route: auto
tools: search_documents, read_document, sheets__*, calculate
inputs:
  - service: Which service? (required)
  - notes: Anything else Kip should know? (long)
request: What do we charge for {service}? {notes}
---
Find the current price list in the documents or spreadsheets. Quote the exact
line you used and the file it came from. If two files disagree, show both and
say which one is newer. Don't guess a price that isn't written down.
