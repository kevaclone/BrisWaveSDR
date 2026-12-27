BrisWave SDR - for the RTL-SDR Blog V3 on Windows 10/11
=======================================================

SET UP (once)
  1. Unzip this folder anywhere.
  2. Plug in the dongle. Download Zadig from https://zadig.akeo.ie and run it.
     Options > List All Devices. Choose "Bulk-In, Interface (Interface 0)".
     Check the USB ID reads 0BDA 2838, pick WinUSB, press Replace Driver.
     (If SDR++ or SDR# already works with your dongle, this is done.)

RUN
  Double-click "Start BrisWave SDR.bat". No window stays open: a small hidden
  server stops by itself after you close the app. If the app does not appear,
  use "Start with window (troubleshooting).bat" to see why.
  If Windows SmartScreen warns you: More info > Run anyway.
  Press "Start dongle" and choose the RTL-SDR in the list.
  "Demo signals" lets you try the controls with no dongle.

The ADS-B window looks up registration and type at adsbdb.com (untick Online lookup
  to stop). Types, and Australian registrations, built in as a fallback come from the Mictronics aircraft database, via
  github.com/wiedehopf/tar1090-db.

WHILE YOU LISTEN
  WFM shows RDS station names and text. NFM shows CTCSS and DCS tones, UHF CB
  selcall and DTMF. DAB+ shows pictures when a station sends them.

MORE DECODERS (Data tab)
  Marine DSC (156.525 MHz), 433 MHz sensors, SSTV pictures (145.800 MHz for the
  space station) and ISS packet (145.825 MHz, in the APRS window).
  DSC is not a safety watch. The 433 MHz decoder follows the message formats
  documented by rtl_433 (GPL-2.0-or-later, github.com/merbanan/rtl_433).

DATA DECODERS (Data tab)
  ADS-B aircraft, AIS ships, APRS, ACARS and RS41 weather balloons, each in
  its own window. The dongle does one job at a time: the radio pauses while a
  decoder runs, and tuning the radio takes the dongle back.
  Maps are downloaded from openstreetmap.org, so they need the internet.
  Pager messages are deliberately not decoded.

LIMITS
  * DAB+: audio, station names and now-playing text. No slideshow pictures,
    and old-style DAB (MP2) services are not played.
  * Police, ambulance and fire radio is digital (police encrypted).
  * Below 24 MHz the V3 samples directly: use a long wire antenna.
  * Frequencies change. Never rely on this app for safety.

The USB driver code follows librtlsdr (GPL-2.0-or-later); this app is
shared under the same licence.

DAB+
  Open the DAB+ tab, press Scan all blocks (about a minute), click a station.
  If signal stays below 100%, try a manual RF gain on the Radio tab.

SOURCE AND LICENCES
  GPL-2.0-or-later (COPYING.txt). Full source is in the "source" folder.
  ACARS demodulator adapted from acarsdec, (c) Thierry Leconte (LGPL-2.0).
  RS41 frame layout from the work of rs1729 (github.com/rs1729/RS).
  AAC audio decoding: FAAD2, (c) Nero AG, www.nero.com, compiled to
  WebAssembly from https://github.com/knik0/faad2 (commit in source/aac).
