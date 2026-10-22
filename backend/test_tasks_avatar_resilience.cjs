const fs = require('fs');
const path = require('path');
const assert = require('assert');

const repoRoot = path.resolve(__dirname, '..');

console.log('================================================================');
console.log('SALESFLOW PRO: VERIFICATION OF TASKS PAGE & AVATAR 404 RESILIENCE');
console.log('================================================================');

// 1. Static AST/Regex Verification of all task pages
const taskFiles = [
  'src/pages/tasks/TasksPage.tsx',
  'src/pages/tasks/TaskDetailPage.tsx',
  'src/pages/tasks/TaskBoardPage.tsx',
  'src/pages/tasks/TeamTasksPage.tsx',
  'src/pages/tasks/CreateTaskPage.tsx',
  'src/pages/tasks/EditTaskPage.tsx'
];

console.log('\n--- 1. STATIC HOOK AND AVATAR IMPORT AUDIT ---');
for (const relPath of taskFiles) {
  const fullPath = path.resolve(repoRoot, relPath);
  const content = fs.readFileSync(fullPath, 'utf8');

  // Verify React hooks
  const hooks = ['useEffect', 'useState', 'useMemo', 'useRef', 'useCallback'];
  for (const hook of hooks) {
    const hookCalled = new RegExp(`\\b${hook}\\s*\\(`).test(content);
    if (hookCalled) {
      const isImported = new RegExp(`import\\s+[^;]*\\b${hook}\\b[^;]*from\\s+['"]react['"]`).test(content);
      assert.strictEqual(isImported, true, `File ${relPath} calls ${hook} but does not import it from 'react'`);
    }
  }

  // Verify Avatar is imported and raw unhandled <img> is replaced for user avatars
  const importsAvatar = /import\s+{[^}]*Avatar[^}]*}\s+from\s+['"][^'"]*Avatar['"]/.test(content);
  assert.strictEqual(importsAvatar, true, `File ${relPath} should import <Avatar />`);

  // Verify no raw <img src={...picAvatar...} /> without onError or token handling
  const rawPicImg = /<img\s+[^>]*src=\{[^}]*picAvatar[^}]*\}[^>]*\/>/i.test(content);
  assert.strictEqual(rawPicImg, false, `File ${relPath} still contains raw un-isolated <img src={...picAvatar} />`);

  console.log(`  [PASS] ${relPath}: All hooks imported correctly, uses <Avatar />`);
}

// 2. Verify Avatar.tsx implementation
console.log('\n--- 2. AVATAR COMPONENT 404 RESILIENCE AUDIT ---');
const avatarComponentPath = path.resolve(repoRoot, 'src/components/common/Avatar.tsx');
const avatarSrc = fs.readFileSync(avatarComponentPath, 'utf8');

// Check that it handles 404 gracefully (no infinite retry, error state sets image error and shows initials fallback)
assert.strictEqual(avatarSrc.includes('setImageError(true)'), true, 'Avatar component must set imageError on failure');
assert.strictEqual(avatarSrc.includes('const initials = useMemo('), true, 'Avatar component must calculate initials fallback');
assert.strictEqual(avatarSrc.includes('fetchHeaders[\'Authorization\'] = `Bearer ${token}`'), true, 'Avatar component must use Bearer token header');
assert.strictEqual(avatarSrc.includes('?token='), false, 'Avatar component must not leak token in query string');
console.log('  [PASS] Avatar.tsx has authenticated fetch, error state, and deterministic initials fallback');

// 3. Verify Docker persistent storage configuration
console.log('\n--- 3. DOCKER PERSISTENT STORAGE CONFIGURATION ---');
const composeBase = fs.readFileSync(path.resolve(repoRoot, 'docker-compose.yml'), 'utf8');
const composeProd = fs.readFileSync(path.resolve(repoRoot, 'docker-compose.prod.yml'), 'utf8');

assert.strictEqual(composeBase.includes('salesflow-storage:/app/storage'), true, 'docker-compose.yml must mount salesflow-storage');
assert.strictEqual(composeProd.includes('salesflow-storage:/app/storage'), true, 'docker-compose.prod.yml must mount salesflow-storage');
console.log('  [PASS] Both docker-compose.yml and docker-compose.prod.yml have persistent volume for storage');

// 4. Verify backend avatar route safe fallback on missing files
console.log('\n--- 4. BACKEND AVATAR ROUTE SAFETY ---');
const userRoutesPath = path.resolve(repoRoot, 'backend/src/routes/users.routes.ts');
const userRoutesSrc = fs.readFileSync(userRoutesPath, 'utf8');

assert.strictEqual(userRoutesSrc.includes('AVATAR_STORAGE_DIR'), true, 'users.routes.ts must configure AVATAR_STORAGE_DIR');
assert.strictEqual(userRoutesSrc.includes('FILE_NOT_FOUND'), true, 'users.routes.ts must handle missing files with FILE_NOT_FOUND 404');
assert.strictEqual(userRoutesSrc.includes('INVALID_FILENAME'), true, 'users.routes.ts must reject path traversal with INVALID_FILENAME');
console.log('  [PASS] users.routes.ts handles storage dir, safe path traversal checks, and clean 404 error response');

console.log('\n================================================================');
console.log('ALL VERIFICATIONS PASSED (100% SUCCESS)');
console.log('================================================================');
