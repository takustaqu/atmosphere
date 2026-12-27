// What the tests call from inside the page: the library, and the React sample
// mounted on a root they can render into again
import { createRoot, type Root } from 'react-dom/client';
import { Atmosphere, AtmosphereRenderer, CUBE_FACE_CAMERAS, renderCubeFaces, resolveConditions } from '../src/index.js';
import { AtmosphereCanvas, type AtmosphereCanvasProps } from '../examples/react/index.js';

const roots = new Map<string, Root>();

Object.assign(window, {
  Atmosphere,
  AtmosphereRenderer,
  CUBE_FACE_CAMERAS,
  renderCubeFaces,
  resolveConditions,
  // Exercise the asynchronous poll with real programs on SwiftShader too.
  // Only the completion flag is emulated. Native drivers keep their own.
  enableLinkPolling(gl: WebGLRenderingContext) {
    if (gl.getExtension('KHR_parallel_shader_compile')) return;
    const ext = gl.getExtension.bind(gl), param = gl.getProgramParameter.bind(gl);
    gl.getExtension = ((name: string) => name === 'KHR_parallel_shader_compile'
      ? { COMPLETION_STATUS_KHR: 0x91B1 } : ext(name)) as typeof gl.getExtension;
    gl.getProgramParameter = (program, name) => name === 0x91B1 || param(program, name);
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
