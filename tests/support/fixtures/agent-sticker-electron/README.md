# Agent sticker encoder fixtures

Two synthetic 72×72 PNGs and their byte-for-byte output from Electron 45.3.4 / Chromium
156.0.8078.100, produced by the product renderer scaler with its default WebP options.
For each input the default picture and 96 px thumbnail used identical bytes. The encoder
added a 456-byte ICCP chunk and set the VP8X ICC flag; neither source PNG has a profile.
The original PNG has no account data and is retained for the actual prepare step.
