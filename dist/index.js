import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import * as React from 'react';
import CrazyGLWrapper, { useContent, useHeroAnimationFrame, useHeroReady } from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';
/* ─────────────────────────────────────────────────────────────────────────
   Ocean Above — top-down stylised water with foam and sun glints.

   Height field h(p, t) = FBM in 2D with wind drift. Colour = deep
   blue at low h, shallow at mid, foam at the steepest gradients.
   Sun glints come from a Phong-like spec on the screen-space
   gradient (∇h) — same trick as the other water heroes, just
   without the camera-tilt projection.
   ───────────────────────────────────────────────────────────────────────── */
const VERT = `#version 300 es
in vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`;
const FRAG = `#version 300 es
precision highp float;
out vec4 outColor;

uniform vec2  u_resolution;
uniform float u_time;
uniform vec2  u_input;
uniform float u_inputActive;

uniform vec3  u_deep;
uniform vec3  u_shallow;
uniform vec3  u_foam;
uniform vec3  u_sun;
uniform float u_amplitude;
uniform float u_scale;
uniform float u_windSpeed;
uniform float u_foamAmount;
uniform float u_sunStrength;

float h21(vec2 p) {
	p = fract(p * vec2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return fract(p.x * p.y);
}
float vNoise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x),
	           mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
	float v = 0.0, a = 0.55;
	for (int i = 0; i < 5; i++) {
		v += a * vNoise(p);
		p = p * 2.05 + vec2(11.0, -7.0);
		a *= 0.5;
	}
	return v;
}

float waveHeight(vec2 p, float t) {
	vec2 q = p * (2.4 / max(u_scale, 0.05));
	q.x += t * u_windSpeed * 0.18;
	float h1 = fbm(q);
	float h2 = fbm(q * 2.1 + vec2(t * 0.14, -t * 0.08));
	return mix(h1, h2, 0.45);
}

// Pointer disturbance model — what a real finger does to water:
//   1. DEPRESSION at the touch point (water pushed down)
//   2. UPWELLING RIM just outside the depression (displaced water bulges
//      upward forming a crown)
//   3. Multiple EXPANDING WAVELETS emanate outward continuously, each
//      at a different age so the wake reads as a flowing series of
//      rings, not a single frozen radial sine
//   4. Radial OUTWARD DISPLACEMENT of the sample point in the immediate
//      vicinity so the underlying wave pattern bends around the touch.
void pointerPush(vec2 fragUV, vec2 cursor, out vec2 pushDisp, out float pushH) {
	pushDisp = vec2(0.0);
	pushH = 0.0;
	vec2 toC = fragUV - cursor;
	float d = length(toC);
	if (d < 1e-4) return;
	vec2 dir = toC / d;

	// 1. Central depression — water pushed DOWN where the finger sits.
	float depression = -exp(-pow(d / 0.085, 2.0)) * 0.55;

	// 2. Upwelling crown — displaced water bulges upward in a thin ring.
	const float RIM_R = 0.115;
	float rim = exp(-pow((d - RIM_R) / 0.04, 2.0)) * 0.50;

	// 3. Expanding wavelets. Four rings staggered by 0.5 s phase so there
	//    is always one near the cursor and one farther out. Each ring's
	//    intensity fades as it ages, and it widens slightly so the
	//    leading edge softens like real surface tension dissipation.
	float wave = 0.0;
	for (int i = 0; i < 4; i++) {
		float t0 = mod(u_time + float(i) * 0.5, 2.0);
		float ringR = 0.13 + t0 * 0.30;
		float age = t0 / 2.0;
		float intensity = (1.0 - age) * 0.36;
		float ringW = 0.035 + age * 0.045;
		wave += exp(-pow((d - ringR) / ringW, 2.0)) * intensity;
	}

	// 4. Radial sample-point displacement — water pattern bends outward
	//    away from the cursor in the disturbed zone.
	pushDisp = dir * exp(-pow(d / 0.20, 2.0)) * 0.10;

	pushH = depression + rim + wave;
}

void main() {
	vec2 res = u_resolution;
	vec2 fragUV = (gl_FragCoord.xy - 0.5 * res) / min(res.x, res.y);

	vec2 pushDisp = vec2(0.0);
	float pushH = 0.0;
	if (u_inputActive > 0.5) {
		float aspect = res.x / min(res.x, res.y);
		vec2 cursor = vec2((u_input.x - 0.5) * aspect, (u_input.y - 0.5));
		pointerPush(fragUV, cursor, pushDisp, pushH);
	}

	// The displacement is added to the sample point so the wave
	// pattern bends around the cursor.
	vec2 sampleP = fragUV + pushDisp;
	float h = waveHeight(sampleP, u_time) + pushH;
	h *= u_amplitude;

	// Sample neighbours for an analytic gradient — used for foam mask
	// (high-gradient regions) and for the sun glint normal. Keep the
	// pointer effect consistent across all 3 samples so the gradient
	// reflects the disturbed wave field, not just the unperturbed one.
	float e = 0.005;
	vec2 dispX = pushDisp;
	vec2 dispY = pushDisp;
	float pushHX = pushH;
	float pushHY = pushH;
	if (u_inputActive > 0.5) {
		float aspect = res.x / min(res.x, res.y);
		vec2 cursor = vec2((u_input.x - 0.5) * aspect, (u_input.y - 0.5));
		pointerPush(fragUV + vec2(e, 0.0), cursor, dispX, pushHX);
		pointerPush(fragUV + vec2(0.0, e), cursor, dispY, pushHY);
	}
	float hX = (waveHeight(fragUV + vec2(e, 0.0) + dispX, u_time) + pushHX) * u_amplitude;
	float hY = (waveHeight(fragUV + vec2(0.0, e) + dispY, u_time) + pushHY) * u_amplitude;
	vec2 grad = vec2(hX - h, hY - h) / e;
	float gradLen = length(grad);

	// Base water colour — deep at low h, shallow at high h.
	vec3 col = mix(u_deep, u_shallow, smoothstep(0.30, 0.85, h));

	// Foam — appears on the SHARPEST slopes (where the wave is breaking).
	float foamMask = smoothstep(0.45, 1.30, gradLen) * u_foamAmount;
	// Add a fine high-frequency foam noise so the foam line has texture.
	float foamN = fbm(fragUV * 18.0 + vec2(u_time * 0.5, 0.0));
	foamMask *= 0.6 + 0.4 * smoothstep(0.4, 0.85, foamN);
	col = mix(col, u_foam, clamp(foamMask, 0.0, 0.85));

	// Sun glints — Phong on the analytic normal toward a fixed sun.
	vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));
	vec3 sunDir = normalize(vec3(0.45, 0.78, 0.40));
	vec3 V = vec3(0.0, 1.0, 0.0);   // top-down view
	vec3 H = normalize(V + sunDir);
	float spec = pow(max(0.0, dot(N, H)), 220.0);
	col += u_sun * spec * 1.6 * u_sunStrength;

	// Vignette + grain.
	float vr = length(fragUV);
	col *= 1.0 - smoothstep(0.65, 1.45, vr) * 0.40;
	uvec2 g = uvec2(gl_FragCoord.xy) ^ uvec2(uint(u_time * 71.41));
	g = g * 1664525u + 1013904223u;
	g.x += g.y * 1664525u; g.y += g.x * 1664525u; g ^= (g >> 16u);
	col += (float(g.x & 0xFFu) / 255.0 - 0.5) * 0.012;

	outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;
function parseHex(hex) {
    const h = hex.replace('#', '');
    const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(f, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function compile(gl, t, s) {
    const sh = gl.createShader(t);
    gl.shaderSource(sh, s);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error('[ocean-above]', gl.getShaderInfoLog(sh));
        throw new Error('compile');
    }
    return sh;
}
function OceanAboveHero(props) {
    const { size, input, reducedMotion, deepColor = '#0a1f44', shallowColor = '#2a7da8', foamColor = '#ffffff', sunColor = '#fff5d0', amplitude = 0.35, scale = 1.75, windSpeed = 0.2, foamAmount = 0.5, sunStrength = 1.1, } = props;
    const content = useContent(props);
    useHeroReady(props);
    const canvasRef = React.useRef(null);
    const glRef = React.useRef(null);
    const programRef = React.useRef(null);
    const uRef = React.useRef({});
    React.useEffect(() => {
        const c = canvasRef.current;
        if (!c)
            return;
        const gl = c.getContext('webgl2', { antialias: false, alpha: false });
        if (!gl)
            return;
        glRef.current = gl;
        try {
            const p = gl.createProgram();
            gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERT));
            gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, FRAG));
            gl.linkProgram(p);
            if (!gl.getProgramParameter(p, gl.LINK_STATUS))
                throw new Error('link');
            programRef.current = p;
            const buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
            const loc = gl.getAttribLocation(p, 'a_position');
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
            for (const n of ['u_resolution', 'u_time', 'u_input', 'u_inputActive', 'u_deep', 'u_shallow', 'u_foam', 'u_sun', 'u_amplitude', 'u_scale', 'u_windSpeed', 'u_foamAmount', 'u_sunStrength']) {
                uRef.current[n] = gl.getUniformLocation(p, n);
            }
            gl.useProgram(p);
        }
        catch { }
    }, []);
    React.useEffect(() => {
        const c = canvasRef.current, gl = glRef.current;
        if (!c || !gl)
            return;
        const dpr = Math.min(size.dpr, 2);
        const w = Math.max(1, Math.floor(size.width * dpr)), h = Math.max(1, Math.floor(size.height * dpr));
        if (c.width !== w)
            c.width = w;
        if (c.height !== h)
            c.height = h;
        gl.viewport(0, 0, w, h);
    }, [size.width, size.height, size.dpr]);
    const eff = reducedMotion ? 0 : windSpeed;
    useHeroAnimationFrame(props.rootRef, ({ elapsed }) => {
        const gl = glRef.current, p = programRef.current, c = canvasRef.current;
        if (!gl || !p || !c)
            return;
        gl.useProgram(p);
        const u = uRef.current;
        const [dR, dG, dB] = parseHex(deepColor);
        const [sR, sG, sB] = parseHex(shallowColor);
        const [fR, fG, fB] = parseHex(foamColor);
        const [snR, snG, snB] = parseHex(sunColor);
        gl.uniform2f(u.u_resolution, c.width, c.height);
        gl.uniform1f(u.u_time, elapsed);
        gl.uniform2f(u.u_input, input.x, 1 - input.y);
        gl.uniform1f(u.u_inputActive, input.active ? 1 : 0);
        gl.uniform3f(u.u_deep, dR, dG, dB);
        gl.uniform3f(u.u_shallow, sR, sG, sB);
        gl.uniform3f(u.u_foam, fR, fG, fB);
        gl.uniform3f(u.u_sun, snR, snG, snB);
        gl.uniform1f(u.u_amplitude, amplitude);
        gl.uniform1f(u.u_scale, scale);
        gl.uniform1f(u.u_windSpeed, eff);
        gl.uniform1f(u.u_foamAmount, foamAmount);
        gl.uniform1f(u.u_sunStrength, sunStrength);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    return (_jsxs(_Fragment, { children: [_jsx("crazygl-stage", { style: { background: deepColor }, children: _jsx("canvas", { ref: canvasRef, className: "crazygl-ocean-above-canvas", "aria-hidden": "true" }) }), _jsx("crazygl-content", { children: content.node })] }));
}
export default function OceanAbove(props) {
    return _jsx(CrazyGLWrapper, { hero: OceanAboveHero, metadata: metadata, ...props });
}
export { metadata };
