# Road-trip weather

A small web app that shows the forecast along a car route, at the time you will reach each point.

**Open it:** https://samuraisid777.github.io/road-trip-weather/ (works on phones; use "Add to Home Screen" to keep it like an app).

## What it does

- Enter a start, a destination and a departure date and time (in the start's local time).
- It finds the driving route and splits it into checkpoints (automatically, or every 10–100 km).
- For each checkpoint it works out when you'll be there, adding a traffic margin and rest breaks. Then it looks up the hourly forecast for that place and time.
- It shows the route on a map coloured by driving conditions, a temperature and rain chart by distance, and a table for every checkpoint.
- Use the **departure slider** to move the start time by up to ±7 days. The bar strip scores every departure time across that range, so you can see the best windows at a glance. **Jump to best** picks the departure with the least bad weather. **Prefer daylight** also counts time driven after dark.

Conditions are rated Good, Fair, Caution or Poor from the weather code (rain, snow, fog, thunderstorms), wind gusts (Fair from 31 mph / 50 km/h, Caution from 40 mph / 65 km/h, Poor from 56 mph / 90 km/h), visibility and ice risk. A rest break that would fall in the last 30 minutes of the drive is skipped.

## Running it

It is plain HTML, CSS and JavaScript with no build step and no API keys. Serve the folder with any static server:

```sh
cd route_weather
python3 -m http.server 8080
# open http://localhost:8080
```

It also works on any static host, such as Firebase Hosting or GitHub Pages.

## Data sources (free, no key)

- Geocoding: Nominatim (OpenStreetMap), with Open-Meteo geocoding as fallback. You can also type `lat,lon`.
- Routing: the OSRM public demo server.
- Weather: Open-Meteo hourly forecast, up to 16 days ahead.
- Town names for checkpoints: BigDataCloud's client-side reverse geocoding.

The public OSRM and Nominatim servers are for light use. For heavy traffic, host your own or switch to a paid provider in the `API` object in `app.js`.
