// Keep the real poll, program selection and redraw callbacks. Only the driver
// is simulated: a slow storm links just after its temporary first paint.
export function surface({ parallel = true, slowStorm = false, halfFloat = false } = {}) {
  const started = performance.now(), completion = 0x91b1;
  const draws: number[] = [], shares: number[] = [];
  const held = new Set<number>(), failed = new Set<number>(), deleted: number[] = [];
  let programs = 0, bound = 0;
  const gl = new Proxy<Record<string, unknown>>({
    getExtension: (name: string) => halfFloat && name.startsWith('OES_texture_half_float')
      ? { HALF_FLOAT_OES: 2 } : parallel && name === 'KHR_parallel_shader_compile'
      ? { COMPLETION_STATUS_KHR: completion } : null,
    createProgram: () => ++programs,
    deleteProgram: (program: number) => deleted.push(program),
    getShaderParameter: () => true,
    getProgramParameter: (program: number, key: number) => key === completion
      ? !held.has(program) && (!slowStorm || performance.now() - started >= (program === 1 ? 560 : 448))
      : !failed.has(program),
    CURRENT_PROGRAM: 0x8b8d,
    getParameter: (key: number) => key === 0x8b8d ? bound : halfFloat ? 16384 : 0,
    useProgram: (program: number) => { bound = program; },
    getUniformLocation: (_: number, name: string) => name === 'u_xfade' ? {} : null,
    uniform1f: (_: unknown, share: number) => shares.push(share),
    checkFramebufferStatus: () => 1,
    drawArrays: () => draws.push(bound),
  }, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key.startsWith('create')) return () => ({});
      if (/^[A-Z_0-9]+$/.test(key)) return 1;
      return () => {};
    },
  });
  const canvas = Object.assign(new EventTarget(), {
    width: 320, height: 200, clientWidth: 320, clientHeight: 200, getContext: () => gl,
  }) as unknown as HTMLCanvasElement;
  return {
    canvas, draws, shares, held, failed, deleted,
    get programs() { return programs; },
    get bound() { return bound; },
    set bound(id: number) { bound = id; },
  };
}
