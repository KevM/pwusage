# App Store terms (custom EULA and /terms)

pwusage's Terms of Use live in one place,
[`cmd/next-app/src/lib/legal/terms-of-use.ts`](../cmd/next-app/src/lib/legal/terms-of-use.ts). The
website renders them at `/terms`, and `scripts/print-terms.ts` prints the same text for App Store
Connect. Edit the module only; never edit the App Store copy by hand.

**Status (2026-12-04): draft, not published.** The text has `[[REVIEW: ...]]` placeholders for facts
and legal choices only the owner or a lawyer can supply. While any remain, `/terms` is `noindex` and
the print script refuses to run without `--draft`.

## Why a custom EULA

Without one, the App Store applies [Apple's standard EULA](https://www.apple.com/legal/internet-services/itunes/dev/stdeula/),
which says nothing about estimates, Tesla's services or commands that change a Powerwall. A custom
EULA must include, and may not contradict, Apple's minimum terms (Apple Developer Program License
Agreement, Schedule 1, Exhibit B). The draft maps them to sections:

| Apple minimum term | Section |
| --- | --- |
| Acknowledgement (between you and the developer, not Apple) | 1 |
| Scope of license (non-transferable, Apple-branded products, Usage Rules) | 6 |
| Maintenance and support | 12 |
| Warranty (Apple refund, no other Apple obligation) | 10 |
| Product claims | 12 |
| Intellectual property claims | 12 |
| Legal compliance (embargo, restricted parties) | 13 |
| Developer name, address, phone and email | 16 (placeholders) |
| Third-party terms (e.g. mobile data plan) | 8 |
| Apple as third-party beneficiary | 15 |

Product-specific sections: Tesla dependency and account access (3), estimates not advice (4),
Battery Saver and Sync to Tesla (5).

A matching website page is appropriate: the same terms cover the website, TRMNL and AI assistant
connections, and App Store Connect's field takes plain text only, so `/terms` is the readable,
linkable copy.

## Open questions for the owner or a lawyer

These are the `[[REVIEW: ...]]` placeholders plus decisions the draft does not make:

1. **Developer legal name, postal address and phone** (Apple requires all three). App Store
   Connect's 1.0.0 copyright reads "2026 RSMH LLC"; confirm that is the contracting entity.
2. **Minimum age.** Age rating is 4+, but the terms are a contract and need a Tesla account.
3. **Limitation of liability**: exclusions and cap, and how they work for consumers abroad.
4. **Governing law, venue, and whether to use arbitration** (not drafted; needs advice).
5. **Source code license (decided 2026-12-04).** The repository is under FSL-1.1-ALv2 with RSMH LLC
   as licensor (`LICENSE.md`); section 6 says that license governs the code and the terms govern
   the app and service. Confirm the code is owned by (or assigned to) RSMH LLC.
6. **Territories.** Apply the custom EULA in every territory where the app is offered, or only some
   (e.g. if the liability clause is only reviewed for the US)? Availability is not set yet.
7. **Consumer law outside the US** (EU/UK/Australia): mandatory rights the disclaimers cannot remove.
8. **Effective date and change notice**: how users learn of updates (post-only, or in-app notice).
9. **Shared sites**: whether a member who starts Battery Saver on a shared site should carry any
   extra obligation toward the other members.

## Privacy policy consistency

The terms match `/privacy` on: Tesla handles sign-in and permissions, revoking in Tesla's
third-party app settings, Battery Saver sending reserve changes and scheduled restores, Open-Meteo
weather, TRMNL, Delete Account, and support@fm.rodeo. Gaps in the privacy policy found while
drafting (not changed here; they need their own review):

- **Sync to Tesla** writes the rate plan to the Powerwall and stores sync attempts; the policy
  mentions only Battery Saver commands.
- **AI assistant connections** (`/mcp`): an AI app can read homes, live power, daily energy and the
  bill after OAuth; the policy does not mention these connections or the tokens stored for them.
- **AI rate plan handoff**: rate plan data passed to and from an AI assistant the user chooses.
- **Live Activity push tokens**: the server stores APNs tokens for Battery Saver Live Activities.
- **Public utility rate data**: the policy says the country code is checked; it does not name the
  source of public rate plans.

## App Store Connect changes (after review, not before)

App `pwusage`, Apple ID `6818639504`. As of 2026-12-04 (read-only checks): no custom EULA, the
TestFlight License Agreement is empty, version 1.0.0 is in Prepare for Submission, and no price
schedule or availability is set.

1. Resolve every placeholder, merge, and confirm `https://pwusage.fm.rodeo/terms` is live.
2. Produce the text: `cd cmd/next-app && npx tsx scripts/print-terms.ts > /tmp/pwusage-eula.txt`.
3. **Custom EULA.** App Information → General Information → License Agreement → Edit → "Apply a
   custom EULA to all chosen countries or regions", paste the text, choose territories, Done, Save.
   Or with the CLI: `asc eula create --app 6818639504 --agreement-text "$(cat /tmp/pwusage-eula.txt)" --territory "<territories>"`.
   Later edits: `asc eula update --id <EULA_ID> --agreement-text ...`. Territories need availability
   set first (`asc pricing schedule create --app 6818639504 --free ...`).
4. **TestFlight (optional).** TestFlight → Test Information → License Agreement: paste the same
   text, or `asc api PATCH /v1/betaLicenseAgreements/66a0bffa-30c0-4799-8a9a-e57148309efd` with
   `agreementText`.
5. Optionally link `/terms` in the version's description or marketing materials; the product page
   shows a License Agreement link once a custom EULA exists.
6. Link Terms of Use in the iOS app next to Privacy Policy (`AboutSheet.swift`, `SignInView.swift`)
   once `/terms` is live.
