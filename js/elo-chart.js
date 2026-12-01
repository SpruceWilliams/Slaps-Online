(() => {
  const canvas = document.getElementById("elo-probability-chart");
  const controls = document.getElementById("elo-probability-control");
  const input = document.getElementById("elo-probability-gap");
  const output = document.getElementById("elo-probability-output");
  const context = canvas?.getContext("2d");
  if (!context || !controls || !input || !output) return;

  const xLimit = 1000;
  const highestDensity = 0.0016;
  const scale = Math.log(10) / 400;
  const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
  const signed = new Intl.NumberFormat(undefined, { signDisplay: "exceptZero", useGrouping: false });
  let frame = 0;

  function winChance(gap) {
    return 1 / (1 + 10 ** (-gap / 400));
  }

  function density(offset) {
    const chance = winChance(offset);
    return scale * chance * (1 - chance);
  }

  function draw() {
    frame = 0;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    const pixelsWide = Math.round(width * ratio);
    const pixelsHigh = Math.round(height * ratio);
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    const style = getComputedStyle(canvas);
    const color = name => style.getPropertyValue(name).trim();
    const area = { left: 48, right: width - 22, top: 29, bottom: height - 52 };
    const x = offset => area.left + (offset + xLimit) / (2 * xLimit) * (area.right - area.left);
    const y = value => area.bottom - value / highestDensity * (area.bottom - area.top);
    const gap = input.valueAsNumber;

    function line(x1, y1, x2, y2) {
      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
      context.stroke();
    }

    function traceCurve(end) {
      for (let offset = -xLimit; offset < end; offset += 5) context.lineTo(x(offset), y(density(offset)));
      context.lineTo(x(end), y(density(end)));
    }

    context.font = "12px " + style.fontFamily;
    context.fillStyle = color("--muted");
    context.lineWidth = 1;
    context.strokeStyle = color("--border");
    context.textAlign = "right";
    context.textBaseline = "middle";
    for (const value of [0, 0.0004, 0.0008, 0.0012, 0.0016]) {
      const row = y(value);
      line(area.left, row, area.right, row);
      context.fillText(value ? value.toFixed(4) : "0", area.left - 7, row);
    }

    context.beginPath();
    context.moveTo(area.left, area.bottom);
    traceCurve(gap);
    context.lineTo(x(gap), area.bottom);
    context.closePath();
    context.fillStyle = color("--green");
    context.globalAlpha = 0.2;
    context.fill();
    context.globalAlpha = 1;

    context.strokeStyle = color("--control-border");
    line(area.left, area.top, area.left, area.bottom);
    line(area.left, area.bottom, area.right, area.bottom);
    context.fillStyle = color("--muted");
    context.textAlign = "center";
    context.textBaseline = "top";
    const ticks = width < 360 ? [-1000, 0, 1000] : [-1000, -500, 0, 500, 1000];
    for (const tick of ticks) {
      const column = x(tick);
      line(column, area.bottom, column, area.bottom + 4);
      context.fillText(String(tick).replace("-", "−"), column, area.bottom + 8);
    }

    context.strokeStyle = color("--green");
    context.lineWidth = 2.5;
    context.beginPath();
    context.moveTo(area.left, y(density(-xLimit)));
    traceCurve(xLimit);
    context.stroke();

    const markerX = x(gap);
    const markerY = y(density(gap));
    context.strokeStyle = color("--pink");
    context.lineWidth = 1.5;
    context.setLineDash([4, 3]);
    line(markerX, markerY, markerX, area.bottom);
    context.setLineDash([]);
    context.beginPath();
    context.arc(markerX, markerY, 4, 0, 2 * Math.PI);
    context.fillStyle = color("--lime");
    context.fill();
    context.stroke();

    context.font = "700 13px " + style.fontFamily;
    context.fillStyle = color("--text");
    context.textAlign = "left";
    context.fillText("Probability density", area.left, 4);
    context.textAlign = "center";
    context.fillText("Match-to-match offset (Elo points)", width / 2, height - 21, width - 12);
  }

  function scheduleDraw() {
    if (!frame) frame = window.requestAnimationFrame(draw);
  }

  function updateGap() {
    const gap = input.valueAsNumber;
    const label = signed.format(gap) + " Elo";
    const chance = winChance(gap);
    input.setAttribute("aria-valuetext", label);
    output.textContent = label + " · Player A " + percent.format(chance) + " · Player B " + percent.format(1 - chance);
    scheduleDraw();
  }

  canvas.hidden = false;
  controls.hidden = false;
  input.addEventListener("input", updateGap);
  window.addEventListener("slaps:theme-change", scheduleDraw);
  window.addEventListener("resize", scheduleDraw);
  if (window.ResizeObserver) new ResizeObserver(scheduleDraw).observe(canvas);
  updateGap();
})();
