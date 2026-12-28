import example from '../../../course/data/example.json';

const reference = '/structure/' + example.pdb + '.pdb';
const courseSites = example.positions;
const defaultSky = '#ffffff';

function atSite(auth_seq_id) {
  return { auth_asym_id: example.chain, auth_seq_id };
}

async function waitForMolstar(timeoutMs = 6000) {
  const deadline = performance.now() + timeoutMs;
  while (!globalThis.molstar?.Viewer) {
    if (performance.now() > deadline) {
      throw new Error('未能载入 Mol*，请检查本地资源或点击重试。');
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return globalThis.molstar;
}

function scene(mvs, file, representation = 'cartoon', sky = defaultSky) {
  const builder = mvs.createBuilder();
  const protein = builder
    .download({ url: file?.path ?? reference })
    .parse({ format: file?.format === 'cif' ? 'mmcif' : 'pdb' })
    .modelStructure();
  const reprType =
    representation === 'surface'
      ? 'surface'
      : representation === 'ball_and_stick'
        ? 'ball_and_stick'
        : 'cartoon';
  const sizeFactor = reprType === 'cartoon' ? 1.2 : reprType === 'ball_and_stick' ? 0.85 : 1.0;
  const ribbon = protein
    .component({ selector: file?.chain ? { auth_asym_id: file.chain } : 'polymer' })
    .representation({ type: reprType, size_factor: sizeFactor });
  ribbon.color({ color: '#5189f5' });
  if (file) {
    const colors = ['#4484ec', '#139fa4', '#9065d5', '#d15785', '#55a561', '#767fb1'];
    for (const [index, chain] of file.chains.entries()) {
      ribbon.color({ color: colors[index % colors.length], selector: { auth_asym_id: chain } });
    }
    if (file.sites.length) {
      protein
        .component({
          selector: file.sites.map((auth_seq_id) => ({ auth_asym_id: file.chain, auth_seq_id })),
        })
        .representation({ type: 'ball_and_stick', size_factor: 1.15 })
        .color({ color: '#f18338' });
    }
    builder.canvas({ background_color: sky });
    return builder.getState();
  }
  ribbon.color({
    color: '#19afc1',
    selector: { auth_asym_id: example.chain, beg_auth_seq_id: 23, end_auth_seq_id: 36 },
  });
  protein
    .component({ selector: courseSites.map((site) => ({ ...atSite(site), label_atom_id: 'CA' })) })
    .representation({ type: 'spacefill', size_factor: 0.73 })
    .color({ color: '#275694' });
  builder.canvas({
    background_color: sky,
    custom: {
      molstar_postprocessing: {
        enable_ssao: true,
        ssao_params: { samples: 16, radius: 2.9, bias: 0.75 },
      },
    },
  });
  return builder.getState();
}

export async function createViewer(container, file, options = {}) {
  const molstar = await waitForMolstar();
  const controls = molstar.lib.plugin.PluginConfig.Viewport;
  let currentBg = options.background || defaultSky;
  let currentRepr = options.representation || 'cartoon';
  let currentSites = file?.sites ?? [...courseSites];

  const viewer = await molstar.Viewer.create(container, {
    extensions: ['mvs'],
    config: [
      [controls.ShowIllumination, false],
      [controls.ShowXR, 'never'],
    ],
    layoutIsExpanded: false,
    layoutShowControls: false,
    layoutShowRemoteState: false,
    layoutShowSequence: false,
    layoutShowLog: false,
    layoutShowLeftPanel: false,
    volumeStreamingDisabled: true,
    viewportShowReset: false,
    viewportShowScreenshotControls: false,
    viewportShowControls: false,
    viewportShowExpand: false,
    viewportShowToggleFullscreen: false,
    viewportShowSettings: false,
    viewportShowSelectionMode: false,
    viewportShowAnimation: false,
    viewportShowTrajectoryControls: false,
    viewportFocusBehavior: 'disabled',
    viewportBackgroundColor: currentBg,
  });

  try {
    const canvas = viewer.plugin.canvas3d;
    if (!canvas) throw new Error('Mol* 需要 WebGL，请检查图形加速设置。');
    await viewer.loadMvsData(scene(molstar.lib.extensions.mvs, file, currentRepr, currentBg), 'mvsj');
    viewer.plugin.managers.snapshot.clear();
    if (!viewer.plugin.managers.structure.hierarchy.current.structures.length) {
      throw new Error('结构未能载入，请检查坐标或重新获取文件。');
    }
    canvas.setProps({
      camera: { mode: 'orthographic', helper: { axes: { name: 'off', params: {} } } },
      renderer: { selectColor: 0xff8832, selectStrength: 0.91, dimStrength: 0 },
      marking: { enabled: false },
    });

    let framed = false;
    function reset(duration = 220) {
      const camera = canvas.camera;
      const { width, height } = camera.viewport;
      if (width <= 1 || height <= 1) {
        framed = false;
        return;
      }
      if (file) {
        canvas.requestCameraReset({ durationMs: duration });
        framed = true;
        return;
      }
      const radius = Math.max(11.8, 16.5 / Math.max(1, width / height));
      const frame = camera.getInvariantFocus(
        [25, 24, 25],
        radius,
        [0.9165, 0.4, 0],
        [0.34, -0.779, 0.526],
      );
      canvas.requestCameraReset({ snapshot: frame, durationMs: duration });
      framed = true;
    }

    function setSites(sites) {
      if (!file && (!Array.isArray(sites) || sites.some((site) => !courseSites.includes(site)))) {
        throw new RangeError('选区不在当前示例的编号映射中。');
      }
      currentSites = [...new Set(sites)];
      viewer.structureInteractivity({
        action: 'select',
        elements: currentSites.length
          ? {
              items: currentSites.map((n) =>
                file ? { auth_asym_id: file.chain, auth_seq_id: n } : atSite(n),
              ),
            }
          : undefined,
      });
    }

    async function setRepresentation(mode) {
      if (mode === currentRepr) return;
      const snapshot = canvas.camera.getSnapshot();
      currentRepr = mode;
      await viewer.loadMvsData(
        scene(molstar.lib.extensions.mvs, file, currentRepr, currentBg),
        'mvsj',
      );
      setSites(currentSites);
      canvas.requestCameraReset({ snapshot, durationMs: 0 });
    }

    function setBackground(hex) {
      currentBg = hex;
      const numeric = parseInt(hex.replace('#', ''), 16);
      if (Number.isFinite(numeric)) {
        canvas.setProps({ renderer: { backgroundColor: numeric } });
      }
    }

    async function snapshot() {
      try {
        const helper = viewer.plugin.helpers?.viewportScreenshot;
        if (helper?.getImageDataUri) {
          const uri = await helper.getImageDataUri();
          if (uri && uri.startsWith('data:image/')) return uri;
        }
      } catch {}
      try {
        canvas.requestDraw(true);
        const glCanvas = container.querySelector('canvas');
        if (glCanvas) return glCanvas.toDataURL('image/png');
      } catch {}
      return null;
    }

    viewer.subscribe(canvas.resized, () => {
      if (!framed) reset(0);
    });
    setSites(currentSites);

    if (file) {
      viewer.handleResize();
      const deadline = performance.now() + 8000;
      while (
        container.isConnected &&
        (!canvas.reprCount.value || !canvas.boundingSphereVisible.radius)
      ) {
        if (performance.now() > deadline) throw new Error('没有可以显示的结构，请检查链和坐标。');
        await new Promise((resolve) => setTimeout(resolve, 32));
      }
      reset(0);
    }

    const resize = new ResizeObserver(() => viewer.handleResize());
    resize.observe(container);

    return {
      setSites,
      setRepresentation,
      setBackground,
      snapshot,
      reset: () => reset(),
      dispose() {
        resize.disconnect();
        viewer.dispose();
      },
    };
  } catch (error) {
    viewer.dispose();
    throw error;
  }
}
