// What the tests call from inside the page: the library, and the React sample
// mounted on a root they can render into again
import { createRoot, type Root } from 'react-dom/client';
import { Atmosphere, AtmosphereRenderer, resolveConditions } from '../src/index.js';
import { AtmosphereCanvas, type AtmosphereCanvasProps } from '../examples/react/index.js';

const roots = new Map<string, Root>();

Object.assign(window, {
  Atmosphere,
  AtmosphereRenderer,
  resolveConditions,
  /**
   * SwiftShader links on the spot and has no KHR_parallel_shader_compile: give
   * a context without it one that says every link has completed, so a test of
   * the renderer's poll runs there too
   */
  emulateParallelLinks(gl: WebGLRenderingContext) {
    if (gl.getExtension('KHR_parallel_shader_compile')) return;
    const extension = gl.getExtension.bind(gl), query = gl.getProgramParameter.bind(gl);
    gl.getExtension = ((name: string) => (name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR: 0x91b1 } : extension(name))) as typeof gl.getExtension;
    gl.getProgramParameter = (p, what) => (what === 0x91b1 ? true : query(p, what));
  },
  renderSky(id: string, props: AtmosphereCanvasProps) {
    let root = roots.get(id);
    if (!root) {
      root = createRoot(document.getElementById(id)!);
      roots.set(id, root);
    }
    root.render(<AtmosphereCanvas {...props} />);
  },
});
