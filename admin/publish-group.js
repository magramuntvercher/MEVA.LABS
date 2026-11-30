(() => {
  const repository = 'magramuntvercher/MEVA.LABS';
  const branch = 'main';
  const backend = CMS.getBackend('github');
  const initialize = backend.init;
  let github;
  let publishing = false;

  backend.init = (...args) => {
    github = initialize(...args);
    return github;
  };

  function readyPullRequests(api) {
    return api.getPullRequests(undefined, 'open', pr =>
      pr.head.repo?.full_name === repository &&
      pr.base.repo?.full_name === repository &&
      pr.base.ref === branch &&
      pr.labels.some(label => label.name === `${api.cmsLabelPrefix || 'decap-cms/'}pending_publish`),
    );
  }

  async function fileSha(api, path, commit) {
    try {
      return await api.getFileSha(path, { branch: commit });
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  async function prepareGroup(api, base, pullRequests) {
    const changes = new Map();
    const parents = new Set([base]);

    async function addFile(path, sha, commonBase) {
      if (!/^(content\/(products|fabrics|settings)\/|assets\/uploads\/)/.test(path) ||
          path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error('El lote incluye una ruta fuera del contenido editable.');
      }
      const [current, original] = await Promise.all([
        fileSha(api, path, base),
        fileSha(api, path, commonBase),
      ]);
      if ((current !== original && current !== sha) ||
          (changes.has(path) && changes.get(path) !== sha)) {
        throw new Error(`Hay cambios incompatibles en ${path}. Revisa la entrada y vuelve a guardarla.`);
      }
      changes.set(path, sha);
    }

    for (const pr of pullRequests) {
      const head = pr.head.sha;
      const comparison = await api.getDifferences(base, head);
      if (comparison.ahead_by === 0) continue;
      const { files, merge_base_commit: commonBase } = comparison;
      if (!commonBase?.sha || !files?.length || files.length >= 300) {
        throw new Error(`No se pudo verificar el contenido completo del cambio #${pr.number}.`);
      }
      for (const file of files) {
        if (file.status === 'renamed') {
          await addFile(file.previous_filename, null, commonBase.sha);
        } else if (!['added', 'modified', 'removed'].includes(file.status)) {
          throw new Error(`El cambio #${pr.number} incluye un tipo de archivo no compatible.`);
        }
        await addFile(file.filename, file.status === 'removed' ? null : file.sha, commonBase.sha);
      }
      parents.add(head);
    }
    return {
      parents: [...parents],
      files: [...changes].map(([path, sha]) => ({ path, sha })),
    };
  }

  function snapshot(pullRequests) {
    return pullRequests.map(pr => `${pr.number}:${pr.head.sha}`).sort().join('\n');
  }

  async function publishGroup(button, status) {
    if (publishing) return;
    publishing = true;
    button.disabled = true;
    try {
      const api = github?.api;
      if (api?.repo !== repository || api.branch !== branch || api.useOpenAuthoring) {
        throw new Error('Inicia sesión con GitHub para publicar en grupo.');
      }
      status.textContent = 'Comprobando las entradas listas…';
      const [main, pullRequests] = await Promise.all([
        api.getDefaultBranch(),
        readyPullRequests(api),
      ]);
      const base = main.commit.sha;
      const group = await prepareGroup(api, base, pullRequests);
      const count = group.parents.length - 1;
      if (!count) {
        status.textContent = 'No hay cambios nuevos en la columna Listo.';
        return;
      }
      const titles = pullRequests
        .filter(pr => group.parents.includes(pr.head.sha))
        .map(pr => `• ${pr.title}`).join('\n');
      if (!window.confirm(`¿Publicar ${count} entradas en un solo despliegue?\n\n${titles}`)) {
        status.textContent = '';
        return;
      }

      status.textContent = 'Preparando el despliegue…';
      const tree = await api.updateTree(base, group.files);
      const commit = await api.createCommit(
        `Publicar ${count} entradas de Decap en grupo`, tree.sha, group.parents,
      );
      const [latest, stillReady] = await Promise.all([
        api.getDefaultBranch(),
        readyPullRequests(api),
      ]);
      if (latest.commit.sha !== base || snapshot(stillReady) !== snapshot(pullRequests)) {
        throw new Error('Las entradas o la rama principal cambiaron. Vuelve a comprobar el lote.');
      }
      await api.patchBranch(branch, commit.sha);
      status.textContent = 'Lote enviado a Netlify. Recarga el Flujo Editorial para actualizar la lista.';
    } catch (error) {
      status.textContent = `No se pudo confirmar la publicación. ${error.message}`;
    } finally {
      publishing = false;
      button.disabled = false;
    }
  }

  function addPublishButton() {
    if (location.hash.split('?')[0] !== '#/workflow' ||
        document.getElementById('publish-editorial-group')) return;
    const heading = [...document.querySelectorAll('h1')].find(
      element => element.textContent.trim() === 'Flujo Editorial',
    );
    if (!heading) return;
    const controls = document.createElement('div');
    controls.id = 'publish-editorial-group';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Publicar en grupo';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    button.addEventListener('click', () => publishGroup(button, status));
    controls.append(button, status);
    heading.parentElement.parentElement.append(controls);
  }

  new MutationObserver(addPublishButton).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', addPublishButton);
  CMS.init();
})();
