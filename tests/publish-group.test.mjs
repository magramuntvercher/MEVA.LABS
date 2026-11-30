import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../admin/publish-group.js', import.meta.url), 'utf8');
const repository = 'magramuntvercher/MEVA.LABS';

function setup({ confirm = true, conflict = false, mainMoved = false } = {}) {
  const branchUpdates = [];
  const trees = [];
  const commits = [];
  let reads = 0;
  let click;
  let status;
  function element(tag) {
    return {
      append() {},
      setAttribute() {},
      addEventListener(event, callback) { click = callback; },
      set textContent(value) { if (tag === 'p') status = value; },
    };
  }
  const pullRequests = ['first', 'second', 'draft', 'merged'].map((head, index) => ({
    number: index + 1,
    title: head,
    head: { repo: { full_name: repository }, sha: head },
    base: { repo: { full_name: repository }, ref: 'main' },
    labels: [{ name: head === 'draft' ? 'decap-cms/draft' : 'decap-cms/pending_publish' }],
  }));
  const backend = {
    init: () => ({
      api: {
        repo: repository,
        branch: 'main',
        cmsLabelPrefix: '',
        async getDefaultBranch() {
          reads++;
          return { commit: { sha: mainMoved && reads > 1 ? 'other' : 'base' } };
        },
        async getPullRequests(head, state, filter) {
          assert.equal(state, 'open');
          return pullRequests.filter(filter);
        },
        async getDifferences(base, head) {
          assert.equal(base, 'base');
          assert.notEqual(head, 'draft');
          if (head === 'merged') return { ahead_by: 0 };
          return {
            ahead_by: 1,
            merge_base_commit: { sha: 'original' },
            files: [
              { filename: `content/products/${head}.json`, status: 'modified', sha: head },
              ...(head === 'second'
                ? [{ filename: 'assets/uploads/photo.jpg', status: 'added', sha: 'image' }]
                : []),
            ],
          };
        },
        async getFileSha(path, { branch }) {
          if (path.endsWith('.jpg')) throw Object.assign(new Error('Missing'), { status: 404 });
          return conflict && branch === 'base' ? 'changed' : 'original-file';
        },
        async updateTree(base, files) {
          trees.push({ base, files });
          return { sha: 'tree' };
        },
        async createCommit(message, tree, parents) {
          commits.push({ message, tree, parents });
          return { sha: 'batch' };
        },
        async patchBranch(...args) { branchUpdates.push(args); },
      },
    }),
  };
  runInNewContext(script, {
    CMS: { getBackend: () => backend, init: () => backend.init() },
    document: {
      body: {},
      getElementById: () => null,
      querySelectorAll: () => [{ textContent: 'Flujo Editorial', parentElement: { parentElement: element() } }],
      createElement: element,
    },
    location: { hash: '#/workflow' },
    window: { addEventListener() {}, confirm: () => confirm },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { this.callback(); }
    },
  });
  return { publish: () => click(), branchUpdates, trees, commits, status: () => status };
}

test('publishes only ready changes and their media with one production branch update', async () => {
  const batch = setup();
  await batch.publish();
  assert.equal(batch.trees.length, 1);
  assert.deepEqual(Array.from(batch.trees[0].files, file => [file.path, file.sha]), [
    ['content/products/first.json', 'first'],
    ['content/products/second.json', 'second'],
    ['assets/uploads/photo.jpg', 'image'],
  ]);
  assert.equal(batch.commits.length, 1);
  assert.deepEqual(Array.from(batch.commits[0].parents), ['base', 'first', 'second']);
  assert.deepEqual(batch.branchUpdates, [['main', 'batch']]);
});

test('does not update production when cancelled or when files or main changed', async () => {
  for (const options of [{ confirm: false }, { conflict: true }, { mainMoved: true }]) {
    const batch = setup(options);
    await batch.publish();
    assert.deepEqual(batch.branchUpdates, []);
    if (options.conflict) assert.match(batch.status(), /incompatibles/);
    if (options.mainMoved) assert.match(batch.status(), /rama principal cambiaron/);
  }
});
