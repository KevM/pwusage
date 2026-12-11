# Voice and Terms

How pwusage sounds, and what it calls things. Applies to every user-facing
string: iOS app, widgets, Control Center control, Live Activities, web app,
TRMNL markup, and notifications. Code identifiers, API routes and database
names are not bound by this list.

## Voice

The product in one sentence, in the owner's words:

> Time your heavy energy use for when grid power is cheapest, and save your
> battery for when rates spike.

- **Plain.** Everyday words a homeowner uses: energy use, rates, cheapest.
  No tariff-engine vocabulary on screen.
- **Benefit first.** Lead with what the person gets ("Start at 2 PM to save
  about $1.40"), then the detail.
- **Honest about estimates.** Say "about" and "estimated" where numbers are
  estimates; never promise a saving.
- **Calm.** No exclamation marks, interjections, "please" or "sorry".

Tension to manage: **plain vs. precise.** The app's numbers are careful; the
words around them should be simple. When they conflict, keep the number exact
and simplify the sentence.

### Tone dials

| Moment | Turn up | Turn down |
|---|---|---|
| Recommendation ("good time to start") | benefit, confidence | detail |
| Errors / unavailable data | clarity, next step | personality |
| Battery Saver changes (touches the Powerwall) | directness, consequence | brevity |
| Empty states (no jobs yet) | guidance | detail |

## Word list

| Use | Don't use | Meaning |
|---|---|---|
| Smart Shift | Load Timing, load timing | The feature that finds the cheapest time to run heavy energy use |
| Battery Saver | Battery Hold, hold, battery hold | Keeps a big job, like charging the car, from running down the Powerwall, to spare the battery the wear: it raises the backup reserve while the job runs so solar and the grid cover it, then restores the reserve. It is not about saving charge for when rates spike |
| job | load, load profile, run (as a noun), appliance | Something heavy you run: EV charging, dishwasher, laundry, or a custom job. Also the heavy use Battery Saver detects and waits on ("Waiting for a job to finish") |
| Home, home use | load, home load, load power | The house's power draw (the "Home" tile, "Home use (kW)" chart series) |
| rate plan | tariff, tariff data, active tariff | The utility pricing plan for a site, with its seasons and rate periods |
| From Tesla, From public utility rates, Entered by you | Tesla, Estimated, Custom (as a source) | Where a rate plan came from. Separate from who chose it ("Chosen automatically", "Chosen by you") and from **Verified by you**; public rates keep their estimated label even when verified |
| Restore Original Tesla Rate Plan | Revert, Undo override | Puts back the saved Tesla plan an override replaced, for chosen dates. It never changes the Powerwall |
| Sync to Tesla | Send to Tesla, Upload, Push | Sends PWUsage's rate plan to the Powerwall, after a confirmation |
| Check Tesla | Sync, Pull from Tesla | Pulls Tesla's current rate plan into PWUsage. It never changes the Powerwall |
| fixed comparison plan | reference plan, baseline tariff | The flat plan savings are compared against; changing it never changes the plan for your energy |
| export cushion | surplus, observed tariff surplus, billing-cycle balance, balance | kWh exported this billing cycle in a rate period that can cover new use in that same period |
| import gap | deficit, shortfall | kWh imported beyond exports this billing cycle in a rate period; new use there is priced at the grid rate |
| Even | Balanced | A rate period with neither an export cushion nor an import gap |
| net export, net import | surplus, deficit | Daily or live grid totals (today's grid net). Not the billing-cycle export cushion / import gap |
| rate, grid rate | marginal rate, tariff rate, buy rate | Price per kWh from the grid, now or in a period |
| rate period, or the period's name (Peak, Off-Peak) | tariff period, TOU period | A time window in a rate plan with its own rate |
| billing cycle | cycle snapshot | The current bill's date range |
| start, run (verbs) | execute, perform | Beginning a job |

### Rules

- **Never use "job" bare.** Always qualify it with an action, an owner, or its
  name: "Shift your job", "Start a job", "Add a custom job", "Dishwasher".
  Outside Smart Shift (notifications, widgets), name the job rather than say
  "your job".
- **"Job" covers both the saved job and one use of it.** Use "Job details", not
  "Job run details".
- **Battery Saver is about the Powerwall, not the phone.** The first mention on
  any surface makes that clear ("Keeps a big job, like charging the car, from
  running down your Powerwall"), because "Battery Saver" also names phone
  power-saving modes.
- **Capitalization:** title case for navigation titles, tab labels and buttons
  ("Smart Shift", "Start Job", "Turn Off Battery Saver"); sentence case for
  body text, captions and VoiceOver hints.
- **Smart Shift's main page has no numbers to decode.** The page answers
  "when should I plug in, or start this job?" in plain words: no kWh, export
  cushion, bank or billing-cycle text. Every job uses the same page, so these
  lines are shared:
  - Headline: "Plug in at 7:00 PM", "Plug in tomorrow at 7:00 PM", "Plug in
    Wed at 7:00 PM", "Plug in now" for a car; "Start tomorrow at 8:00 AM",
    "Start now" for the other jobs. A charge a week or more away adds the
    date. The job's name is the page title, so the headline leaves it out.
  - Savings: "Save about $7.56", or "No cheaper time today" when now is best.
    Estimates keep "about". A charging plan from the server shows a saving
    only when it is $0.25 or more.
  - Supporting line: "Covers your trips through Sat, Dec 19", "Enough for
    your next 10 days of trips", "Nothing on your calendar for the next 10
    days". "Next charge: Sat at 9:00 PM" is one quiet line under a second
    charge.
  - Battery card: "Battery now: about 70%" (no "about" once the owner entered
    it), "Charges to 80%" (or "At your 80% target" once it is there).
  - Details row: "How this is worked out". The numbers the page leaves out
    (rates, kWh, the export cushion, the billing cycle, freshness, forecast
    notes) live in that sheet, where the word list above applies.
  - **Plug in** is the car's verb for "start". Use it for cars and "Start" for
    every other job.
- **The bank terms belong to the details sheet.** The "Distance to net zero"
  chart, with its projected kWh in a rate period, is the on-device estimate's
  bank, and only the details sheet shows it. There, positive is **banked**,
  negative is **owed** ("18 kWh banked now", "6 kWh owed now"), and energy the
  bank cannot cover is bought at the **full rate**. These are deliberate Smart
  Shift terms; do not replace them with "export cushion", "import gap" or "grid
  rate" there. A charging plan from the server has no bank chart and uses the
  word list. Everywhere else, use the word list. **Net zero** is the bank's
  goal. The chart slot says "Save <amount>" without "about"; the headline and
  VoiceOver include it.
- **Time of Use is the niche; say it where we explain it.** A Powerwall plus a
  Time of Use rate plan is the core of what pwusage helps with (solar is a
  bonus). Use "Time of Use" on explainer surfaces only: the About page,
  help and FAQ text, and onboarding. Tie it to rate plans and rate periods
  ("A Time of Use rate plan splits the day into rate periods, like Peak and
  Off-Peak, each with its own rate."). Everywhere else, say "rate plan" and
  the period's name. Never use the abbreviation "TOU".
- **No dashes as separators in sentences.** Use a middle dot (·) for compact
  metadata ("Off-Peak · $0.12/kWh") or a new sentence.

## Examples

| Before | After |
|---|---|
| Good fit now · Your observed tariff surplus covers this run's estimated energy. | Good time to start · Your export cushion covers this job. |
| Your surplus won't cover a full load. | Your export cushion won't cover this whole job. |
| Uses 3.2 kWh of observed surplus · Buys 1.1 kWh at tariff rates | 3.2 kWh from your export cushion · 1.1 kWh at the grid rate |
| No observed balance · estimated at buy rate | No export cushion here yet · priced at the grid rate |
| Deficit 12 kWh | Import gap 12 kWh |
| Tariff data needed · An active tariff is missing, so load costs and surplus coverage cannot be estimated. | Add a Rate Plan · Smart Shift needs your rate plan to compare costs. |
| Watching home usage for a large load to finish | Waiting for a job to finish |
| Load 1.2 kW | Home 1.2 kW |
| Load Profiles | Jobs |
| View load timing and estimate appliance costs by tariff period | See the cheapest time to start your jobs |
| Stopping a hold restores the reserve saved when it started. | Turning off Battery Saver restores your previous backup reserve. |
