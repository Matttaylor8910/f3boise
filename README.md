# F3 Boise
The F3 Boise website and pax stats. For more info, hit up Backslash on slack.

### URLs
#### Main website links: 
https://f3boise.com/  
https://f3boise.com/fng  
https://f3boise.com/workouts  
https://f3boise.com/gte  

#### Stats pages: 
https://f3boise.com/ao/all  
https://f3boise.com/ao/bleach  
https://f3boise.com/ao/rise  
etc

#### PAX pages:
https://f3boise.com/pax/backslash  
https://f3boise.com/pax/huckleberry  
https://f3boise.com/pax/freighter  
etc

#### Other helpful pages:
https://f3boise.com/q-line-up  
https://f3boise.com/backblasts  
https://f3boise.com/ao/all/kotter  
https://f3boise.com/family-tree  
https://f3boise.com/bestie-web  

### Events
Region events (convergences, CSAUPs, 2nd F, service) live in the Firestore `events` collection and show at https://f3boise.com/calendar and on the home page. Any signed-in, confirmed PAX can add one from the Events page.

They used to live in a Google Calendar. To bring that calendar's events over (safe to run again, it updates rather than duplicates):

```
node scripts/import-calendar-events.js           # dry run, prints what it would import
node scripts/import-calendar-events.js --write   # writes to Firestore (needs gcloud credentials for f3-boise)
```

To work on events locally without touching production, run `npx firebase emulators:start --only firestore`, import with `FIRESTORE_EMULATOR_HOST=localhost:8080`, and run `localStorage.setItem('firestoreEmulator', '1')` in the browser console.
