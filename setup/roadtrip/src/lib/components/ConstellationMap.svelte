<script lang="ts">
	import cityIndex from '#lib/data/cityIndex.json';
	import trips from '#lib/data/trips.json';

	// Equirectangular-ish projection tuned for the lower 48 corridor
	const px = (lng: number) => ((lng + 125) / 53) * 920 + 40;
	const py = (lat: number) => ((47 - lat) / 19) * 520 + 40;

	const byId = Object.fromEntries(cityIndex.map((c) => [c.id, c]));
	const path = (ids: string[]) =>
		ids
			.map(
				(id, i) =>
					`${i ? 'L' : 'M'} ${px(byId[id].coords.lng).toFixed(0)} ${py(byId[id].coords.lat).toFixed(0)}`
			)
			.join(' ');

	const westPath = path(trips.trips.find((t) => t.id === 'west')!.cityIds);
	const southPath = path(['austin-tx', ...trips.trips.find((t) => t.id === 'south')!.cityIds]);
	const a = byId['austin-tx'],
		n = byId['new-orleans-la'];
	const nolaPath = `M ${px(a.coords.lng).toFixed(0)} ${py(a.coords.lat).toFixed(0)} Q ${((px(a.coords.lng) + px(n.coords.lng)) / 2).toFixed(0)} ${(py(a.coords.lat) + 35).toFixed(0)} ${px(n.coords.lng).toFixed(0)} ${py(n.coords.lat).toFixed(0)}`;

	const r = (nights: number, role?: string) =>
		role === 'home' ? 11 : Math.min(4 + 2 * Math.sqrt(Math.max(nights, 1)), 20);

	// Labels are sized in viewBox units, so a 1000-unit map squeezed into a phone
	// rendered them at ~4px. --k scales them back to their token size on screen.
	let width = $state(1000);
	const k = $derived(1000 / Math.max(width, 1));

	// Label priority when they collide: origin/anchor/home first, then by nights.
	const order = cityIndex
		.map((c, i) => ({ i, w: (c.role ? 1000 : 0) + c.nights }))
		.sort((a, b) => b.w - a.w)
		.map((o) => o.i);
	let svg: SVGSVGElement;
	let unlabelled = $state<string[]>([]);

	// At phone widths full-size labels overlap: try each label on its usual side,
	// then mirrored; if neither fits inside the map without overlapping a label
	// already placed, hide it and name the city under the map instead.
	function place() {
		const labels = svg.querySelectorAll<SVGTextElement>('text.label');
		const placed: DOMRect[] = [];
		const hidden: number[] = [];
		const hits = (b: DOMRect) =>
			b.x < 0 ||
			b.x + b.width > 1000 ||
			b.y < 0 ||
			placed.some(
				(p) =>
					b.x < p.x + p.width && p.x < b.x + b.width && b.y < p.y + p.height && p.y < b.y + b.height
			);
		for (const i of order) {
			const el = labels[i];
			if (!el) continue;
			const c = cityIndex[i];
			const dx = c.label?.dx ?? 12;
			const anchor = c.label?.anchor ?? 'start';
			const cx = px(c.coords.lng);
			el.removeAttribute('visibility');
			el.setAttribute('x', String(cx + dx));
			el.setAttribute('text-anchor', anchor);
			let b = el.getBBox();
			if (hits(b)) {
				el.setAttribute('x', String(cx - dx));
				el.setAttribute('text-anchor', anchor === 'end' ? 'start' : 'end');
				b = el.getBBox();
			}
			if (hits(b)) {
				el.setAttribute('visibility', 'hidden');
				hidden.push(i);
			} else placed.push(b);
		}
		unlabelled = hidden.sort((x, y) => x - y).map((i) => cityIndex[i].name);
	}
	$effect(() => {
		void k;
		place();
		document.fonts?.ready.then(place); // widths change once the mono webfont lands
	});
</script>

<div bind:clientWidth={width}>
	<svg
		bind:this={svg}
		style="--k: {k}"
		viewBox="0 0 1000 600"
		role="img"
		aria-label="Route map: dot size shows nights per city; gold line is the western trip, orange the southern corridor, dashed the New Orleans spur."
	>
		<path class="route west" d={westPath} />
		<path class="route nola" d={nolaPath} />
		<path class="route south" d={southPath} />
		{#each cityIndex as c}
			<circle
				class="dot"
				class:anchor={c.role === 'anchor'}
				class:home={c.role === 'home'}
				cx={px(c.coords.lng)}
				cy={py(c.coords.lat)}
				r={r(c.nights, c.role)}><title>{c.name}</title></circle
			>
			<text
				class="label"
				class:major={c.role != null}
				x={px(c.coords.lng) + (c.label?.dx ?? 12)}
				y={py(c.coords.lat) + (c.label?.dy ?? -8)}
				text-anchor={c.label?.anchor ?? 'start'}>{c.name}</text
			>
		{/each}
	</svg>
	{#if unlabelled.length}
		<p class="unlabelled">Also on the map, too close to label: {unlabelled.join(', ')}</p>
	{/if}
</div>

<style>
	svg {
		width: 100%;
		height: auto;
		display: block;
	}
	.unlabelled {
		margin: 0.5rem 0 0;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--muted);
	}
	.route {
		fill: none;
		stroke-width: 1.5;
		stroke-dasharray: 2200;
		stroke-dashoffset: 2200;
		animation: draw 3s ease-out forwards;
	}
	.west {
		stroke: var(--gold);
		animation-delay: 0.4s;
	}
	/* --burnt, not --burnt-light: the west and south routes cross the same space,
	   so they are the pair that most needs to be distinguishable. Against --gold,
	   --burnt-light separates by only ΔE 12.5 (normal vision) / 6.9 (deutan);
	   --burnt clears both at 18.4 / 15.3. */
	.south {
		stroke: var(--burnt);
		animation-delay: 2s;
	}
	.nola {
		stroke: var(--gold);
		stroke-dasharray: 5 5;
		stroke-dashoffset: 0;
		opacity: 0;
		animation: fade 1s ease-out 3.2s forwards;
	}
	@keyframes draw {
		to {
			stroke-dashoffset: 0;
		}
	}
	@keyframes fade {
		to {
			opacity: 0.55;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.route {
			animation: none;
			stroke-dashoffset: 0;
		}
		/* `animation: none` is belt-and-braces. Overriding opacity alone already
		   neutralises the fade, because `@keyframes fade` declares only a `to`
		   and its implicit `from` resolves to whatever opacity is in force —
		   0.55 here, so it animates to itself. That is correct but load-bearing
		   on an implicit value: adding a `from` to the keyframe later would
		   silently reintroduce motion. Killing the animation outright removes
		   the dependency. Opacity must stay set, or the spur renders invisible. */
		.nola {
			animation: none;
			opacity: 0.55;
		}
	}
	.dot {
		fill: var(--dark3);
		stroke: var(--gold);
		stroke-width: 1.5;
	}
	.dot.anchor {
		fill: rgba(200, 90, 0, 0.25);
		stroke: var(--burnt);
		stroke-width: 2;
	}
	.dot.home {
		fill: rgba(212, 168, 67, 0.3);
		stroke: var(--gold);
		stroke-width: 2.5;
	}
	.label {
		font-family: var(--font-mono);
		font-size: calc(var(--text-xs) * var(--k, 1));
		fill: var(--muted);
		letter-spacing: 0.05em;
	}
	.label.major {
		fill: var(--cream);
		font-size: calc(var(--text-sm) * var(--k, 1));
	}
</style>
