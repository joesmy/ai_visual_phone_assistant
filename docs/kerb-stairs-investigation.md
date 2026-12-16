# Investigation: detecting kerbs and stairs

**Question.** Could the proof of concept also warn about kerbs and stairs
outdoors?

**Finding: not with the current model, and not safely within this project.**

1. **The model cannot see them.** COCO-SSD is trained on the 80 COCO classes.
   None are kerbs, steps, stairs, poles, bollards or road crossings. You can
   check this in `vendor/tfjs/coco-ssd.min.js` or the COCO class list: the
   nearest outdoor classes are `traffic light`, `stop sign`, `fire hydrant`,
   `parking meter` and `bench`.
2. **Training a new detector is a project of its own.** It needs thousands of
   labelled photos across lighting, weather and kerb types; training (for
   example a small YOLO model); conversion to TensorFlow.js; and on-phone
   testing. The 001 feedback also warned that detecting many object types on a
   phone is a major challenge in itself.
3. **The safety bar is different.** A misread date gives a wrong answer the
   user can check another way. A missed kerb or step can cause a fall. A
   hazard warning tool needs a far higher detection rate, very low latency and
   validation with blind and low-vision users: a much higher standard of
   evidence than a proof of concept can provide. The 001 pitch scoped the app as an
   information-accessibility tool, "not a cane replacement or navigation aid",
   for this reason.

**Decision.** Keep the scope. The app reads **signs** (street names, platforms,
bus stops, exits), which needs no new model, and lists kerb and stair
detection as future work with the requirements above.

**Evidence to add to the report:** take a photo of some stairs, open the app,
Settings > "Test with a photo", then ask "What is this?". The app reports
that it cannot recognise anything it is confident about, which shows the gap
and shows it declining rather than guessing.
