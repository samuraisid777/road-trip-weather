# Road-trip weather

Weather, daylight and visibility for every stretch of a car journey, at the time you'll actually be there. It also finds the best time to leave in the next 15 days.

**Open it:** https://samuraisid777.github.io/road-trip-weather/. It works on phones; use "Add to Home Screen" to keep it like an app.

## What it does

- **Place search as you type.** A dropdown suggests cities, towns and addresses. "Use my location" fills in the start, and you can add up to 3 stops along the way.
- **Stops with a stay time.** Each stop has a "Stay" setting (pass through, 15 min up to 12 h overnight). Everything after it moves later, and a stop of 15 minutes or more resets the break clock.
- **Best route, checked against Google.**
  - Routes come from Valhalla, which was within about 1–6% of Google Maps' times on US and UK test trips. You get up to 2 alternatives to compare, weather included.
  - OSRM gives a second opinion, with a warning when the two disagree a lot.
  - "Open in Google Maps" shows live traffic. "Match Google Maps drive time" scales every time on the page to Google's.
- **Timed forecast.** The route is split into checkpoints. For each one the app works out when you'll be there, adding traffic (0–50%) and rest breaks (every 1–4 h, 10–90 min; a break due in the last 30 minutes is skipped). It then shows that hour's forecast: weather, temperature and feels-like, chance of rain or snow, snowfall, wind and gusts, and visibility.
- **Forecast double check.** The best estimate is compared with the European (ECMWF), US (GFS) and German (ICON) models. You get a confidence level and the worst and best cases. "Most likely / Worst case / Best case" re-plans everything for that scenario.
- **What's normal.** The same dates in each of the last 10 years at up to 7 places on the route show normal highs and lows, wet and snow days, record cold, rain, snow and gusts, the historical best and worst case, and how the forecast compares with normal.
- **Charts with legends.**
  - A trip timeline plots distance against clock time, with breaks, stops, daylight, sunrise and sunset.
  - An "along the way" chart labels each distance with the time you get there, and shows temperature against the normal range, rain chance, and bands for road conditions, light and visibility.
- **Daylight and visibility.** It shows:
  - how long you'll drive with the sun down, and where;
  - sunrise and sunset along the route, and at the start and destination;
  - every checkpoint labelled Daylight, Low sun, Twilight or Dark;
  - sun-glare warnings when the sun is low and straight ahead in clear weather;
  - the lowest visibility on the route (fog or haze) and where it is.
- **When to leave.**
  - A slider covers every start time from now to the end of the 15-day forecast.
  - A bar for each hour shows how bad the weather would be along the way.
  - "Best times to leave" lists the three best windows; "Prefer daylight" favours driving in daylight.
- **Map, chart and table.**
  - The map has checkpoints coloured by conditions.
  - The chart shows temperature and rain by distance, with bands for conditions, light and visibility.
  - The table has full details for every checkpoint.
- **Share and recent trips.** "Share this trip" makes a link that opens the same trip. Recent trips are remembered on your device.

Conditions are rated Good, Fair, Caution or Poor, from:

- the weather itself: rain, snow, fog and thunderstorms;
- snowfall;
- wind gusts: Fair from 31 mph / 50 km/h, Caution from 40 mph / 65 km/h, Poor from 56 mph / 90 km/h;
- visibility;
- ice risk (rain at about freezing);
- low sun ahead.

## Running it locally

It is plain HTML, CSS and JavaScript with no build step and no API keys:

```sh
python3 -m http.server 8080
# open http://localhost:8080
```

## Data sources (free, no key)

- Place search: Photon (komoot) and Open-Meteo geocoding, with Nominatim as a fallback. You can also type `lat,lon`.
- Routing: Valhalla (FOSSGIS public server), with the OSRM public demo server as a cross-check and fallback.
- Weather: Open-Meteo hourly forecast (today plus 15 days), its ECMWF, GFS and ICON models, and its historical archive (ERA5).
- Town names for checkpoints and "Use my location": BigDataCloud's client-side reverse geocoding.
- Sun position: calculated in the app.

The public Valhalla, OSRM, Photon and Nominatim servers are meant for light use. For heavy traffic, switch providers in the `API` object in `app.js`.
