## [Unreleased — the board's move dialog and dates show the right values (#PULL)]

### Fixed

- **Moving a card on the board no longer offers the previous card's comment and values.** The dialog starts with an empty comment, and shows the value the record already has where its input can show it.
- **Filtering the board by date shows the records of that day in every timezone.** In the Americas it listed the day before.
- **A date field shows the day you entered, in every timezone.** On the ticket page and the board it could show the day before (in the Americas), and the ticket page could add a time such as 5:30 AM (in India).
