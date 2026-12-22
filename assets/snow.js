(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const footer = document.querySelector('.footer-links');
    if (!context || !footer) return;

    canvas.className = 'snow-overlay';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.hidden = true;
    document.body.append(canvas);

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'snow-toggle';
    footer.append(toggle);

    const columns = 72;
    const logos = [];
    const flakes = [];
    let width = 0;
    let height = 0;
    let frame = 0;
    let lastTime = 0;
    let paused = false;

    function randomBetween(min, max) {
        return min + Math.random() * (max - min);
    }

    function addLogo(image) {
        if (!image.naturalWidth) return;

        const sample = document.createElement('canvas');
        sample.width = columns;
        sample.height = Math.round(columns * image.naturalHeight / image.naturalWidth);
        const sampler = sample.getContext('2d');
        sampler.drawImage(image, 0, 0, sample.width, sample.height);
        const pixels = sampler.getImageData(0, 0, sample.width, sample.height).data;
        const surface = [];

        for (let x = 0; x < columns; x++) {
            let top = null;
            // Ignore the transparent or white margins and sample the top of the printed logo.
            for (let y = 0; y < sample.height - 1; y++) {
                const offset = (y * columns + x) * 4;
                const below = offset + columns * 4;
                if (pixels[offset + 3] > 170 && pixels[below + 3] > 170 &&
                    Math.min(...pixels.subarray(offset, offset + 3)) < 195 &&
                    Math.min(...pixels.subarray(below, below + 3)) < 195) {
                    top = y / sample.height;
                    break;
                }
            }
            surface.push(top);
        }
        const depth = surface.map(top => top === null ? 0 : randomBetween(.35, 1.5));
        logos.push({ image, surface, depth });
    }

    function resetFlake(flake, spread = false) {
        flake.x = Math.random() * width;
        flake.y = spread ? Math.random() * height : randomBetween(-45, -5);
        flake.radius = randomBetween(1, 2.8);
        flake.speed = randomBetween(22, 56);
        flake.phase = randomBetween(0, Math.PI * 2);
    }

    function resize() {
        width = document.documentElement.clientWidth;
        height = canvas.clientHeight;
        const scale = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        context.setTransform(scale, 0, 0, scale, 0, 0);
        const count = Math.min(115, Math.max(30, Math.round(width * height / 10500)));
        flakes.length = 0;
        for (let index = 0; index < count; index++) {
            const flake = {};
            resetFlake(flake, true);
            flakes.push(flake);
        }
    }

    function draw(time) {
        const elapsed = lastTime ? (time - lastTime) / 1000 : 0;
        if (lastTime && elapsed < .024) {
            frame = requestAnimationFrame(draw);
            return;
        }
        lastTime = time;
        const step = Math.min(elapsed, .05);
        context.clearRect(0, 0, width, height);

        const visibleLogos = logos.map(logo => ({
            ...logo, bounds: logo.image.getBoundingClientRect()
        })).filter(({ bounds }) => bounds.width && bounds.bottom > 0 && bounds.top < height);

        for (const flake of flakes) {
            const previousY = flake.y;
            flake.x += Math.sin(time / 1600 + flake.phase) * 13 * step;
            flake.y += flake.speed * step;

            for (const { bounds, surface, depth } of visibleLogos) {
                const column = Math.floor((flake.x - bounds.left) / bounds.width * columns);
                const top = surface[column];
                if (top == null) continue;
                const landing = bounds.top + top * bounds.height - depth[column];
                if (previousY + flake.radius <= landing && flake.y + flake.radius >= landing) {
                    for (let neighbor = column - 1; neighbor <= column + 1; neighbor++) {
                        if (surface[neighbor] != null && Math.abs(surface[neighbor] - top) < .045) {
                            depth[neighbor] = Math.min(4, depth[neighbor] + .7);
                        }
                    }
                    resetFlake(flake);
                    break;
                }
            }

            if (flake.y > height + 5 || flake.x < -5 || flake.x > width + 5) resetFlake(flake);
            context.beginPath();
            context.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
            context.fillStyle = 'rgba(255, 255, 255, .83)';
            context.fill();
            context.strokeStyle = 'rgba(87, 107, 130, .25)';
            context.stroke();
        }

        for (const { bounds, surface, depth } of visibleLogos) {
            const columnWidth = bounds.width / columns;
            context.fillStyle = 'rgba(255, 255, 255, .96)';
            for (let column = 0; column < columns; column++) {
                if (surface[column] === null) continue;
                const top = bounds.top + surface[column] * bounds.height;
                context.fillRect(bounds.left + column * columnWidth, top - depth[column],
                    columnWidth + .3, depth[column] + .6);
            }
        }

        frame = requestAnimationFrame(draw);
    }

    function update() {
        cancelAnimationFrame(frame);
        lastTime = 0;
        const active = !paused && !reducedMotion.matches;
        toggle.textContent = paused ? 'Schnee einschalten' : 'Schnee ausschalten';
        canvas.hidden = !active;
        if (!active || document.hidden) return;
        resize();
        frame = requestAnimationFrame(draw);
    }

    for (const image of document.querySelectorAll('.vam-brand img, .kuh-brand img')) {
        if (image.complete) addLogo(image);
        else image.addEventListener('load', () => addLogo(image), { once: true });
    }

    toggle.addEventListener('click', () => {
        paused = !paused;
        update();
    });
    reducedMotion.addEventListener('change', update);
    document.addEventListener('visibilitychange', update);
    window.addEventListener('resize', update);
    update();
})();
