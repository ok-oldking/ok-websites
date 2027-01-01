import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'static');
const { site, projects } = JSON.parse(await fs.readFile(path.join(root, '..', 'projects.json'), 'utf8'));
const manifest = JSON.parse(await fs.readFile(path.join(root, '.generated-manifest.json'), 'utf8'));
const sponsorByRepo = new Map(projects.map(project => [project.github, manifest.projects.find(entry => entry.id === project.id)?.sponsorUrl]));
let failures = [];

async function walk(dir) {
  const files = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full)); else files.push(full);
  } return files;
}

function diskTarget(href, fromFile) {
  const clean = href.split('#')[0].split('?')[0];
  if (!clean || /^(?:https?:|mailto:|tel:|data:|#)/i.test(href)) return null;
  let target;
  if (clean.startsWith('/')) {
    const relativeFile = path.relative(root, fromFile);
    const projectFolder = ['ok-ww'].find(folder => relativeFile === folder || relativeFile.startsWith(folder + path.sep));
    const siteRoot = clean.startsWith('/assets/') ? root : path.join(root, projectFolder || '');
    target = path.join(siteRoot, clean.slice(1));
  } else {
    target = path.resolve(path.dirname(fromFile), clean);
  }
  return path.extname(target) ? target : path.join(target, 'index.html');
}

const mustExist = ['index.html', 'en/index.html', 'ok-ww/index.html', 'ok-ww/en/index.html', 'ok-ww/zh-TW/index.html', 'ok-ww/ja/index.html', 'ok-manager/index.html', 'ok-manager/en/index.html', 'ok-manager/zh-TW/index.html', 'ok-end-field/index.html', 'ok-end-field/zh-TW/index.html', 'community/index.html', 'en/community/index.html', 'zh-TW/community/index.html', 'favicon.ico', 'assets/site.css', 'assets/site.js', 'assets/github-mark.svg', 'assets/qq.svg', 'assets/discord.svg', 'assets/project-icons/ok-script.svg', 'sitemap.xml', 'ok-ww/sitemap.xml', 'ok-manager/sitemap.xml', 'ok-end-field/sitemap.xml', '.nojekyll'];
for (const rel of mustExist) {
  try { await fs.access(path.join(root, rel)); } catch { failures.push(`Missing required output: ${rel}`); }
}

const files = await walk(root); const htmlFiles = files.filter(file => file.endsWith('.html'));
for (const project of projects) {
  const thumbnail = path.join(root, 'assets/social', `${project.id}.jpg`);
  const { format, width, height } = await sharp(thumbnail).metadata();
  if (format !== 'jpeg' || width !== 320 || height !== 320 || (await fs.stat(thumbnail)).size > 24 * 1024) {
    failures.push(`Expected a 320×320 chat icon under 24 KiB for ${project.id}`);
  }
}
for (const file of htmlFiles) {
  const html = await fs.readFile(file, 'utf8');
  if (!/<html lang="[^"]+"/.test(html)) failures.push(`Missing language: ${path.relative(root, file)}`);
  if (!/<meta name="description"/.test(html)) failures.push(`Missing description: ${path.relative(root, file)}`);
  if (!/<meta name="robots" content="index,follow/.test(html) || !/<meta name="keywords"/.test(html)) failures.push(`Missing search metadata: ${path.relative(root, file)}`);
  if (!/<meta property="og:site_name"/.test(html) || !/<meta name="twitter:card" content="summary_large_image"/.test(html)) failures.push(`Missing social metadata: ${path.relative(root, file)}`);
  const socialImage = html.match(/<meta property="og:image" content="https?:\/\/[^"/]+(\/assets\/social\/[^"?#]+\.png)"/)?.[1];
  if (!socialImage || !/<meta name="twitter:image"/.test(html) || !/og:image:width" content="1200"/.test(html)) failures.push(`Missing share image metadata: ${path.relative(root, file)}`);
  else await fs.access(path.join(root, socialImage.replace(/^\//, ''))).catch(() => failures.push(`Missing share image file: ${socialImage}`));
  const relative = path.relative(root, file);
  const project = projects.find(p => p.outputFolder === relative.split(path.sep)[0]) || projects.find(p => !p.outputFolder);
  const thumbnail = new URL(`/assets/social/${project.id}.jpg`, site.url).href;
  const firstImage = html.match(/<img\b[^>]*>/i)?.[0] || '';
  const smallIcon = firstImage.match(/srcset="([^"]+) 1x"/)?.[1];
  if (html.match(/property="og:image" content="([^"]+)"/)?.[1] !== thumbnail ||
      !html.includes(`itemprop="image" content="${thumbnail}"`) || !html.includes(`rel="image_src" href="${thumbnail}"`) ||
      !html.includes('itemprop="name"') || !html.includes('itemprop="description"') || !firstImage.includes(`src="${thumbnail}"`)) {
    failures.push(`Incorrect chat preview metadata: ${relative}`);
  }
  if (!smallIcon?.includes('/assets/project-icons/')) failures.push(`Missing lightweight header icon: ${relative}`);
  else await fs.access(diskTarget(smallIcon, file)).catch(() => failures.push(`Broken header icon: ${relative}`));
  const structuredData = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
  if (!structuredData) failures.push(`Missing structured data: ${path.relative(root, file)}`);
  else { try { JSON.parse(structuredData); } catch { failures.push(`Invalid structured data: ${path.relative(root, file)}`); } }
  if (/<select\b/i.test(html)) failures.push(`Native select found in ${path.relative(root, file)}`);
  const attributes = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map(match => match[1]);
  for (const value of attributes) {
    const target = diskTarget(value, file); if (!target) continue;
    try { await fs.access(target); } catch { failures.push(`Broken internal link in ${path.relative(root, file)}: ${value}`); }
  }
  for (const [, , href] of html.matchAll(/<a\b[^>]*?\shref\s*=\s*(["'])(https?:\/\/(?:[\w-]+\.)*mirrorchyan\.com(?:[/?#][^"']*)?)\1/gi)) {
    const source = new URL(href.replaceAll('&amp;', '&')).searchParams.getAll('source');
    if (source.length !== 1 || source[0] !== 'okscriptcom') failures.push(`Incorrect MirrorChyan source in ${path.relative(root, file)}: ${href}`);
  }
  const actions = html.match(/<div class="hero-actions">([\s\S]*?)<div class="community-meta-row">/)?.[1];
  if (actions) {
    const github = actions.match(/<a class="button" href="https:\/\/github\.com\/([^"]+)">[\s\S]*?<\/a>/);
    const sponsor = actions.match(/<a class="button sponsor-button" href="([^"]+)">/);
    if (!github || sponsor?.[1].replaceAll('&amp;', '&') !== sponsorByRepo.get(github[1]) || (sponsor && sponsor.index !== github.index + github[0].length)) {
      failures.push(`Incorrect repository Sponsor button in ${path.relative(root, file)}.`);
    }
  }
}

const rootLanding = await fs.readFile(path.join(root, 'en', 'index.html'), 'utf8');
const rootChinese = await fs.readFile(path.join(root, 'index.html'), 'utf8');
const rootTraditional = await fs.readFile(path.join(root, 'zh-TW', 'index.html'), 'utf8');
const rootKeywords = rootLanding.match(/name="keywords" content="([^"]*)"/)?.[1] || '';
if (!/okscript/i.test(rootKeywords) || !/okww/i.test(rootKeywords) || !/Wuthering Waves/i.test(rootKeywords) || !/GitHub/i.test(rootKeywords)) failures.push('Root SEO keywords do not include compact aliases, projects, game names, and GitHub.');
if (!/name="description" content="[^"]*ok-ww[^"]*ok-nte[^"]*ok-end-field/.test(rootLanding)) failures.push('Root search description does not list the project ecosystem.');
if (!/"@type":"ItemList"/.test(rootLanding) || !/"alternateName":"okww"/.test(rootLanding)) failures.push('Root structured data does not expose the project catalog and compact aliases.');
if (!/<h3><span>ok-ww<\/span><span class="project-game">— Wuthering Waves<\/span><\/h3>/.test(rootLanding)) failures.push('English project cards do not pair project and game names.');
if (!/<h3><span>ok-ww<\/span><span class="project-game">— 鸣潮<\/span><\/h3>/.test(rootChinese)) failures.push('Simplified Chinese project cards do not localize game names.');
if (!/<h3><span>ok-ww<\/span><span class="project-game">— 鳴潮<\/span><\/h3>/.test(rootTraditional)) failures.push('Traditional Chinese project cards do not localize game names.');
if (/One framework, many projects|Made for real automation work/.test(rootLanding)) failures.push('Removed section subtitles are still present.');
if (/Latest release<\/small><b>source<\/b>/i.test(rootLanding)) failures.push('Framework release still shows source instead of a version.');
if (!/href="https:\/\/pypi\.org\/project\/ok-script\/"/.test(rootLanding) || !/pip install ok-script==[^<\s]+<\/code>/.test(rootLanding)) failures.push('ok-script PyPI installation link is missing its latest version.');
if (rootLanding.includes('meta-release-button')) failures.push('Release download is still present in the stats row.');
if (rootLanding.includes('data-copy=')) failures.push('Non-Chinese pages expose QQ groups.');
// The developer group is listed on the community page; the homepage links there instead of showing chips.
if (!rootChinese.includes('<a class="button community-button" href="./community/">') || rootChinese.includes('data-copy=')) failures.push('ok-script Chinese homepage does not link its community page in place of QQ chips.');
const communityChinese = await fs.readFile(path.join(root, 'community', 'index.html'), 'utf8');
if (!/data-community-panel="ok-script"[\s\S]*?ok-script开发群/.test(communityChinese)) failures.push('Community page does not list the ok-script developer group.');
if (!/<section class="hero hero-framework"><div class="container landing-container hero-grid/.test(rootLanding) || !/<section class="section section-muted"><div class="container landing-container">/.test(rootLanding) || !/id="projects"><div class="container landing-container">/.test(rootLanding)) failures.push('Hero, features, and projects do not share the landing container.');
if (!/class="section-kicker">Projects<\/div>/.test(rootLanding)) failures.push('English projects section label is incorrect.');
if (!/class="section-kicker">项目<\/div>/.test(rootChinese)) failures.push('Chinese projects section label is incorrect.');
if (!/data-language-routing[\s\S]*navigator\.languages[\s\S]*select\('en'\)/.test(rootChinese) || !/data-language-code="en"/.test(rootChinese)) failures.push('Root landing page does not detect browser language with an English fallback.');
if (/data-language-routing/.test(rootLanding)) failures.push('Explicit English URL should not automatically redirect.');
if (rootLanding.indexOf('section-muted') > rootLanding.indexOf('id="projects"')) failures.push('Feature grid does not appear before projects.');
// ok-script publishes community_links.yml, so the hero links to the community page.
if (!rootLanding.includes('<a class="button community-button" href="./community/">') || !/community-meta-row[\s\S]*?community-stars/.test(rootLanding)) failures.push('Root landing page is missing the community button or the GitHub stars row.');
if (!/community-meta-row[\s\S]*?community-stars[\s\S]*?community-updated/.test(rootLanding) || rootLanding.includes('class="meta-row"')) failures.push('Code-updated metadata is not merged into the community/stars row.');
if (!/class="project-meta"[\s\S]*?Latest release[\s\S]*?<time datetime="[^"]*">/.test(rootLanding)) failures.push('Project cards do not show the latest version and update date.');
if (!/data-description-source="github"/.test(rootLanding)) failures.push('Project descriptions are not sourced from GitHub metadata.');
const projectCardClasses = [...rootLanding.matchAll(/<article class="project-card([^"]*)"/g)].map(match => match[1]);
const firstLastProject = projectCardClasses.findIndex(className => className.includes('project-last'));
if (firstLastProject >= 0 && projectCardClasses.slice(firstLastProject).some(className => !className.includes('project-last'))) failures.push('Fresh projects appear after archived or six-month-stale projects.');
const projectsMarkup = rootLanding.match(/<section class="section" id="projects">([\s\S]*?)<\/section>/)?.[1] || '';
if (/community-(?:row|chip|icon)|class="status\b/.test(projectsMarkup)) failures.push('Project cards still expose community links or status badges.');
if (!/class="project-top-meta">\s*<a class="project-stars" href="https:\/\/github\.com\/[^"\/]+\/[^"\/]+"[^>]*>★[^<]+<\/a><a class="github-link"/.test(projectsMarkup)) failures.push('Project-card stars do not link to the GitHub repository.');
if (!/class="community-stars" href="https:\/\/github\.com\/ok-oldking\/ok-script"/.test(rootLanding) || /class="community-stars" href="[^"]*\/stargazers"/.test(rootLanding)) failures.push('Hero GitHub Stars do not link to the repository.');
if (/<a\b[^>]*href="https:\/\/(?:ok-script\.com|ok-ww\.ok-script\.com|app\.ok-script\.com)/i.test(rootLanding)) failures.push('Root landing page still contains domain-based internal navigation.');
const wwLanding = await fs.readFile(path.join(root, 'ok-ww', 'index.html'), 'utf8');
const wwKeywords = wwLanding.match(/name="keywords" content="([^"]*)"/)?.[1] || '';
if (!/okww/i.test(wwKeywords) || !/鸣潮/.test(wwKeywords) || !/GitHub/i.test(wwKeywords)) failures.push('ok-ww SEO keywords do not include its compact alias, localized game name, and GitHub.');
if (!wwLanding.includes('https://ok-ww.ok-script.com/')) failures.push('ok-ww canonical domain is missing.');
if (!wwLanding.includes('大陆版') || wwLanding.includes('中国版')) failures.push('Mainland download label is incorrect.');
if (!wwLanding.includes('faq-section') || wwLanding.indexOf('section-muted') > wwLanding.indexOf('faq-section')) failures.push('FAQ is missing or appears before capabilities.');
if (!/<section class="section faq-section">[\s\S]*?<h2>常见问题<\/h2>/.test(wwLanding) || /<h2>[^<]*(?:Troubleshooting|疑难解答)/i.test(wwLanding)) failures.push('FAQ heading still exposes the source troubleshooting title.');
if (wwLanding.includes('class="cta"')) failures.push('Project landing page still has a bottom download CTA.');
if (/product-window|code-panel|float-card/.test(wwLanding)) failures.push('Decorative fake code or floating release card still exists.');
if (wwLanding.includes('meta-release-button')) failures.push('Project release download is still present in the stats row.');
if (!/class="button primary download-open"[^>]*data-download-chooser-open[^>]*>[\s\S]*?<strong>v?\d[^<]*<\/strong>/.test(wwLanding) || /download-main/.test(wwLanding)) failures.push('Simplified Chinese download button does not open the versioned source chooser.');
const wwDialog = wwLanding.match(/<dialog class="download-dialog"[\s\S]*?<\/dialog>/)?.[0] || '';
if (!/China(?:-setup)?(?:-v?[\d.]+)?\.(?:exe|7z)"[^>]*data-download-source="github"/.test(wwDialog)) failures.push('Source chooser is missing the GitHub China download.');
if (!/Global(?:-setup)?(?:-v?[\d.]+)?\.(?:exe|7z)"[^>]*data-download-source="github"/.test(wwDialog)) failures.push('Source chooser is missing the GitHub Global download.');
if (!/data-download-warning role="alert"[\s\S]*?封号风险[\s\S]*?data-download-warning-confirm/.test(wwDialog) || !/data-download-sources hidden/.test(wwDialog)) failures.push('ok-ww download chooser does not ask to confirm the release risk warning first.');
if (!/data-download-source="mirror"/.test(wwDialog) || wwLanding.includes('class="download-alternatives"')) failures.push('Source chooser does not list the mirrors, or mirrors are still duplicated below the hero.');
// ok-ww publishes community_links.yml, so one hero button replaces the individual chips.
const wwCommunityButton = wwLanding.match(/<a class="button community-button" href="([^"]+)">([\s\S]*?)<\/a>/);
if (!wwCommunityButton || wwCommunityButton[1] !== '../community/?project=ok-ww') failures.push('ok-ww hero is missing the community page button.');
else if (!wwCommunityButton[2].includes('src="../assets/qq.svg"') || !wwCommunityButton[2].includes('src="../assets/discord.svg"')) failures.push('Community button is missing its QQ and Discord icons.');
if (/class="community-chip/.test(wwLanding)) failures.push('ok-ww still shows individual community chips next to the community button.');
const wwQqButtons = [...wwLanding.matchAll(/<button\b[^>]*class="community-chip qq"[^>]*data-copy="(\d{6,12})"[^>]*>([\s\S]*?)<\/button>/g)];
// Upstream can remove QQ groups; validate any that are still published.
if (wwQqButtons.some(([, number, content]) => !content.includes('src="../assets/qq.svg"') || content.match(/<span>群(\d{6,12})(?:\s|<\/span>)/)?.[1] !== number)) failures.push('User QQ group is not formatted as a copy button with an icon.');
const wwRoutingScript = wwLanding.match(/<script data-language-routing>([\s\S]*?)<\/script>/)?.[1];
for (const pathname of ['/ok-ww', '/ok-ww/', '/']) {
  let target;
  try {
    vm.runInNewContext(wwRoutingScript || '', {
      location: { pathname, replace: url => { target = url; } },
      localStorage: { getItem: () => 'en' }
    });
    // ok-ww is a regular project page; every entry path routes by language.
    const expected = './en/';
    if (target !== expected) failures.push(`Incorrect ok-ww routing for ${pathname}: ${target}`);
  } catch (error) {
    failures.push(`Invalid ok-ww routing script: ${error.message}`);
  }
}
if (/926858895|开发者群/.test(wwLanding)) failures.push('Developer QQ group is still visible.');
if (/<a\b[^>]*href="https:\/\/(?:ok-script\.com|ok-ww\.ok-script\.com|app\.ok-script\.com)/i.test(wwLanding)) failures.push('Project landing page still contains domain-based internal navigation.');
if (!wwLanding.includes('href="../"') || !wwLanding.includes('href="../ok-manager/"')) failures.push('Project switcher does not use relative sibling paths.');
const wwDocs = await fs.readFile(path.join(root, 'ok-ww', 'docs', 'index.html'), 'utf8');
if (!/<div class="breadcrumb"><a href="\.\.\//.test(wwDocs)) failures.push('Documentation back link is not relative.');
const wwEnglish = await fs.readFile(path.join(root, 'ok-ww', 'en', 'index.html'), 'utf8');
if (!/class="button primary download-main"[^>]*href="[^"]*Global(?:-setup)?(?:-v?[\d.]+)?\.(?:exe|7z)"/.test(wwEnglish)) failures.push('Non-Chinese locale does not default to the Global installer.');
if (wwEnglish.includes('data-download-chooser') || !wwEnglish.includes('class="dropdown-menu download-menu"') || !/data-download-control data-downloading-label="Downloading…"/.test(wwEnglish)) failures.push('Non-Chinese locales should keep the direct GitHub download split button.');
if (/class="section-kicker">Capabilities|From visual perception to input/.test(wwEnglish)) failures.push('Capabilities heading copy is still visible.');
if (wwEnglish.includes('data-copy=') || !wwEnglish.includes('class="button community-button"')) failures.push('Non-Chinese project page lists QQ groups or lacks the community button.');
const hbrChinese = await fs.readFile(path.join(root, 'ok-hbr', 'index.html'), 'utf8');
const hbrTraditional = await fs.readFile(path.join(root, 'ok-hbr', 'zh-TW', 'index.html'), 'utf8');
if (!hbrChinese.includes('炽焰天穹') || !hbrChinese.includes('GitHub · 安装包') || !hbrTraditional.includes('熾焰天穹') || hbrTraditional.includes('<small>Global</small>')) failures.push('ok-hbr must show the Chinese PC edition with a single installer.');
if ([hbrChinese, hbrTraditional].some(html => /agpl-3\.0/i.test(html))) failures.push('ok-hbr must not inherit the framework license.');
const managerChinese = await fs.readFile(path.join(root, 'ok-manager', 'index.html'), 'utf8');
const managerEnglish = await fs.readFile(path.join(root, 'ok-manager', 'en', 'index.html'), 'utf8');
if (!managerChinese.includes('交给 OK脚本管家') || !managerChinese.includes('faq-section') || !managerChinese.includes('href="../community/?project=ok-manager"')) failures.push('ok-manager Chinese landing page is incomplete.');
if ([managerChinese, managerEnglish].some(html => !/OK-Manager-v[\d.]+-setup\.exe"/.test(html) || /-(?:full|update)\.7z"/.test(html))) failures.push('ok-manager does not offer its installer as the download.');
if (!/data-community-panel="ok-manager"[\s\S]*?https:\/\/qm\.qq\.com\/q\/Da11K9ethe/.test(communityChinese)) failures.push('Community page does not list the ok-manager QQ group.');
if (rootChinese.includes('ok-oldking/ok-script-app')) failures.push('Removed ok-script-app project is still listed.');
const nteChinese = await fs.readFile(path.join(root, 'ok-nte', 'index.html'), 'utf8');
const nteEnglish = await fs.readFile(path.join(root, 'ok-nte', 'en', 'index.html'), 'utf8');
const nteTraditional = await fs.readFile(path.join(root, 'ok-nte', 'zh-TW', 'index.html'), 'utf8');
if (!nteChinese.includes('探索海特洛市') || !nteChinese.includes('https://ok-script.com/ok-nte/') || !/ok-nte-win32-China-setup(?:-v?[\d.]+)?\.exe/.test(nteChinese)) failures.push('ok-nte Chinese landing page is incomplete.');
const nteMirrors = [...nteChinese.matchAll(/href="([^"]+)" data-download-source="mirror"[^]*?<strong>([^<]+)<\/strong>/g)];
const nteMirrorLabels = new Set(nteMirrors.map(([, , label]) => label));
if (!nteMirrors.length || nteMirrors.length !== nteMirrorLabels.size || nteMirrors.some(([, url]) => /mirrorchyan\.com\/[^/]*\/get-start/.test(url))) failures.push('ok-nte download chooser has missing or duplicate mirrors, or links to the MirrorChyan setup guide.');

for (const { id, outputFolder, netdiskMirrors = [] } of projects.filter(project => project.type === 'application')) {
  const html = await fs.readFile(path.join(root, outputFolder, 'index.html'), 'utf8');
  const chooser = html.match(/<dialog class="download-dialog"[\s\S]*?<\/dialog>/)?.[0] || '';
  if (id !== 'ok-ww' && (html.includes('data-download-warning') || !chooser.includes('data-download-sources>'))) {
    failures.push(`${id} should show download sources immediately without a confirmation.`);
  }
  const links = [...chooser.matchAll(/href="([^"]+)" data-download-source="mirror">[^]*?<strong>([^<]+)<\/strong>/g)];
  for (const { url, label } of netdiskMirrors) {
    const host = new URL(url).hostname;
    const matching = links.filter(([, href]) => {
      const hostname = new URL(href).hostname;
      return hostname === host || hostname.endsWith(`.${host}`);
    });
    if (matching.length !== 1 || matching[0][1].replaceAll('&amp;', '&') !== url || matching[0][2] !== label) {
      failures.push(`${id} download chooser does not use the configured ${host} share exactly once.`);
    }
  }
}
// Upstream may publish only the China installer; non-Chinese locales then fall back to it.
if (!nteEnglish.includes('Explore Hethereau') || !/ok-nte-win32-(?:Global|China)-setup(?:-v?[\d.]+)?\.exe/.test(nteEnglish)) failures.push('ok-nte English landing page is incomplete.');
if (!nteChinese.includes('faq-section') || !nteEnglish.includes('faq-section')) failures.push('ok-nte FAQ content was not generated from MkDocs.');
// ok-nte publishes community_links.yml: the hero links to the community page instead of listing groups.
if (!nteChinese.includes('<a class="button community-button" href="../community/?project=ok-nte">') || /data-copy=|1087276729|开发者群/.test(nteChinese)) failures.push('ok-nte does not link its community page in place of individual QQ groups.');
if (nteEnglish.includes('data-copy=') || !nteEnglish.includes('class="button community-button"')) failures.push('ok-nte English landing page lists QQ groups or lacks the community button.');
if (!nteTraditional.includes('繁體中文') || !nteTraditional.includes('計算機視覺') || !nteTraditional.includes('遊戲檔案') || nteTraditional.includes('计算机视觉')) failures.push('ok-nte automatic Traditional Chinese translation is missing or incomplete.');
if (!rootChinese.includes('href=".\/ok-nte\/"')) failures.push('Project ecosystem does not link to the local ok-nte site.');
await fs.access(path.join(root, 'ok-nte', 'docs', 'guides', 'troubleshooting', 'index.html')).catch(() => failures.push('ok-nte Chinese MkDocs routes are missing.'));
await fs.access(path.join(root, 'ok-nte', 'en', 'docs', 'getting-started', 'installation', 'index.html')).catch(() => failures.push('ok-nte English MkDocs routes are missing.'));
const nteCombatPlanner = await fs.readFile(path.join(root, 'ok-nte', 'docs', 'development', 'combat-planner', 'index.html'), 'utf8');
// Upstream may link directly to main instead of providing a relative source link.
if (!/href="https:\/\/github\.com\/BnanZ0\/ok-nte\/tree\/(?:main|[a-f0-9]+)\/src\/char"/.test(nteCombatPlanner) || /href="(?:\.\.\/)+src\/char(?:[#?][^"]*)?"/.test(nteCombatPlanner)) failures.push('ok-nte repository-source links must point to GitHub without unresolved relative paths.');
const starResonance = await fs.readFile(path.join(root, 'ok-star-resonance', 'index.html'), 'utf8');
if (!starResonance.includes('星痕旅程') || !starResonance.includes('https://ok-script.com/ok-star-resonance/') || !/ok-star-resonance-win32-China-setup(?:-v?[\d.]+)?\.exe/.test(starResonance)) failures.push('ok-star-resonance landing page is incomplete.');
if (!starResonance.includes('faq-section') || !starResonance.includes('生活玩法自动化') || !starResonance.includes('夸克网盘')) failures.push('ok-star-resonance project content is incomplete.');
if (!/data-language-routing[\s\S]*"zh-TW":"\.\/zh-TW\/"/.test(starResonance)) failures.push('Automatically translated projects do not expose Traditional Chinese language routing.');
if (!rootChinese.includes('href="./ok-star-resonance/"')) failures.push('Project ecosystem does not link to the local ok-star-resonance site.');
await fs.access(path.join(root, 'ok-star-resonance', 'docs', 'guide', 'troubleshooting', 'index.html')).catch(() => failures.push('ok-star-resonance MkDocs routes are missing.'));
if (!rootChinese.includes('href="./ok-end-field/"')) failures.push('Project ecosystem does not link to the local ok-end-field site.');
await fs.access(path.join(root, 'ok-end-field', 'docs', 'index.html')).catch(() => failures.push('ok-end-field Chinese MkDocs routes are missing.'));
const workflow = await fs.readFile(path.join(root, '..', '.github', 'workflows', 'deploy.yml'), 'utf8');
if (/npm run deploy|DEPLOY_(?:HOST|USER|PASSWORD|PRIVATE_KEY|PATH)/.test(workflow) || !/actions\/configure-pages@v6/.test(workflow) || !/actions\/deploy-pages@v5/.test(workflow)) failures.push('GitHub Actions is not Pages-only or uses an outdated Pages configuration action.');
if (!/id:\s*deployment[\s\S]*?continue-on-error:\s*true[\s\S]*?id:\s*deployment_retry[\s\S]*?if:\s*steps\.deployment\.outcome == 'failure'/.test(workflow)) failures.push('GitHub Pages deployment does not retry after a transient failure.');
if (!/TARGET_REPO_ISSUES_TOKEN/.test(workflow) || !/projects\.json/.test(workflow) || !/actions\/github-script@v9/.test(workflow) || !/ok-websites:generated-site-validation/.test(workflow) || !/state:\s*'closed'/.test(workflow)) failures.push('GitHub Actions does not maintain validation failure issues in source repositories.');
if (!/TARGET_REPO_ISSUES_TOKEN is not configured; skipping/.test(workflow) || /core\.setFailed\('Add the TARGET_REPO_ISSUES_TOKEN/.test(workflow)) failures.push('A missing cross-repository issue token incorrectly fails otherwise successful builds.');
const css = await fs.readFile(path.join(root, 'assets', 'site.css'), 'utf8');
const js = await fs.readFile(path.join(root, 'assets', 'site.js'), 'utf8');
const generatedHtml = await Promise.all(htmlFiles.map(file => fs.readFile(file, 'utf8')));
const generatedTitles = generatedHtml.map(html => html.match(/<title>(.*?)<\/title>/)?.[1]).filter(Boolean);
const generatedDescriptions = generatedHtml.map(html => html.match(/<meta name="description" content="([^"]*)"/)?.[1]).filter(Boolean);
if (new Set(generatedTitles).size !== generatedTitles.length) failures.push('Generated pages contain duplicate SEO titles.');
if (new Set(generatedDescriptions).size !== generatedDescriptions.length) failures.push('Generated pages contain duplicate SEO descriptions.');
if (/fonts\.(?:googleapis|gstatic)\.com|@import\s+url\(/i.test(css) || generatedHtml.some(html => /fonts\.(?:googleapis|gstatic)\.com/i.test(html))) failures.push('Generated site still depends on remote font files.');
if (!/--font-sans:\s*system-ui/.test(css) || !/--font-mono:\s*ui-monospace/.test(css)) failures.push('System font stacks are missing.');
const projectIconFiles = (await fs.readdir(path.join(root, 'assets', 'project-icons'))).filter(file => /\.(?:png|webp)$/i.test(file));
for (const file of projectIconFiles) {
  if (file !== file.toLowerCase()) failures.push(`Project icon filename is not lowercase: ${file}`);
  const icon = await fs.stat(path.join(root, 'assets', 'project-icons', file));
  if (icon.size > 20 * 1024) failures.push(`Project icon is not compressed: ${file} (${icon.size} bytes).`);
}
if (!/class="dropdown-option-icon"><img [^>]*loading="lazy"/.test(wwLanding)) failures.push('Hidden project switcher icons are not lazy-loaded.');
if (!/site\.css\?v=[a-f0-9]{10}"/.test(rootChinese) || !/site\.js\?v=[a-f0-9]{10}"/.test(rootChinese)) failures.push('Shared CSS/JS assets do not use stable content-hash versioning.');
if (!/localStorage\.setItem\('ok-language', link\.dataset\.languageCode\)/.test(js)) failures.push('Manual language preference is not persisted.');
if (!/control\.dataset\.downloading === 'true'/.test(js) || !/toggle\.disabled = true/.test(js)) failures.push('Download controls do not prevent repeated clicks.');
if (!/\.nav-links[^}]*font-size:\s*16px/.test(css) || !/\.dropdown-trigger[^}]*font-size:\s*15px/.test(css)) failures.push('Header typography was not enlarged.');
if (!/\.hero[^}]*z-index:\s*2[^}]*overflow:\s*visible/.test(css)) failures.push('Hero dropdowns can be covered by the following section.');
if (!/\.feature-card[^}]*grid-template-columns:\s*45px/.test(css) || /\.feature-icon[^}]*margin-bottom/.test(css)) failures.push('Feature cards are not using the compact horizontal layout.');
if (/\.hero \.container[^}]*1740px/.test(css) || !/\.landing-container[^}]*1180px/.test(css) || !/\.download-toggle[^}]*align-items:\s*center/.test(css)) failures.push('Landing-section width or dropdown-arrow alignment is incorrect.');
if (!/\.section-kicker[^}]*font-size:\s*18px/.test(css) || !/\.section-head p[^}]*width:\s*66\.666%/.test(css)) failures.push('Project ecosystem heading or lead width is incorrect.');
if (!/#projects \.section-head p[^}]*text-align:\s*right/.test(css)) failures.push('Projects description is not right-aligned.');
if (!/\.hero-framework h1[^}]*font-size:\s*clamp\(36px,\s*4\.5vw,\s*64px\)/.test(css)) failures.push('Framework hero headline size is incorrect.');
if (!/\.faq-content[^}]*width:\s*100%[^}]*max-width:\s*none/.test(css) || !/<section class="section faq-section"><div class="container landing-container">/.test(wwLanding)) failures.push('FAQ does not share the feature-grid width.');
if (!/\.faq-section \.section-head h2[^}]*color:\s*var\(--accent-strong\)[^}]*font-size:\s*clamp\(24px,\s*2\.4vw,\s*32px\)/.test(css) || !/\.faq-section \.faq-content > h2[^}]*font-size:\s*clamp\(20px,\s*2vw,\s*25px\)/.test(css)) failures.push('FAQ heading hierarchy is not visually distinct and compact.');
const rootSitemap = await fs.readFile(path.join(root, 'sitemap.xml'), 'utf8');
for (const [prefix, game] of [['', '白银之城'], ['en/', 'Silver Palace'], ['zh-TW/', '白銀之城']]) {
  const route = `ok-sp/${prefix}`;
  const landing = await fs.readFile(path.join(root, route, 'index.html'), 'utf8');
  const docs = await fs.readFile(path.join(root, route, 'docs/index.html'), 'utf8');
  if (!landing.includes(`<title>ok-sp — ${game}`) || !landing.includes('class="section faq-section"') ||
      !landing.includes('community/?project=ok-sp') || !rootSitemap.includes(`https://ok-script.com/${route}`)) {
    failures.push(`Missing OK-SP project details for ${route}`);
  }
  if (!/ok-sp-win32-Standard-setup-[\d.]+-http-update\.exe"/.test(landing)) failures.push(`Incorrect OK-SP installer for ${route}`);
  const hasDailyScreenshot = [...docs.matchAll(/<img\b[^>]*\ssrc="[^"]*\/daily(-en)?\.(?:webp|png)"/g)]
    .some(([, suffix]) => !suffix || prefix === 'en/');
  if (!docs.includes('ok-sp.exe') || !hasDailyScreenshot) failures.push(`Missing OK-SP setup guide for ${route}`);
  if (landing.includes('agpl-3.0.html') || docs.includes('AGPL')) failures.push(`Incorrect OK-SP license for ${route}`);
}
if (!rootChinese.includes('href="./ok-sp/"') ||
    !/data-community-panel="ok-sp"[^]*?qm\.qq\.com\/q\/58wjnODNQI[^]*?Els00Qan\/ok-sp\/blob\/HEAD\/community\.yml/.test(communityChinese)) {
  failures.push('Missing OK-SP project link or QQ feedback group.');
}
const kiboLicense = 'https://github.com/KaCarl19/ok-kibo/blob/main/LICENSE';
for (const locale of ['', 'en/', 'zh-TW/']) {
  for (const section of ['', 'docs/']) {
    const route = `ok-kibo/${locale}${section}`;
    const html = await fs.readFile(path.join(root, route, 'index.html'), 'utf8');
    const keywords = html.match(/name="keywords" content="([^"]*)"/)?.[1] || '';
    if (/open source|开源软件|開源軟體|オープンソース/i.test(keywords)) failures.push(`Incorrect open source keyword in ${route}`);
    const footer = html.match(/<footer\b[\s\S]*?<\/footer>/)?.[0] || '';
    if (!footer.includes(`href="${kiboLicense}"`)) failures.push(`Missing license link in ${route}`);
    if (!section && !html.includes(`"license":"${kiboLicense}"`)) failures.push(`Incorrect license metadata in ${route}`);
    if (!rootSitemap.includes(`<loc>https://ok-script.com/${route}</loc>`)) failures.push(`Missing sitemap entry for ${route}`);
  }
}
if (!/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(rootSitemap)) failures.push('Sitemap entries are missing last-modified dates.');
if (/<loc>[^<]*\s[^<]*<\/loc>/.test(rootSitemap)) failures.push('Root sitemap contains unencoded whitespace in <loc>.');
if (!rootSitemap.includes('<loc>https://ok-script.com/ok-nte/</loc>') || !rootSitemap.includes('<loc>https://ok-script.com/ok-ap/</loc>') || !rootSitemap.includes('<loc>https://ok-script.com/ok-manager/</loc>')) failures.push('Root sitemap does not include same-origin sub-project pages.');
if (!/<title>ok-ww — 鸣潮/.test(wwLanding) || !/<title>ok-ww — Wuthering Waves/.test(wwEnglish)) failures.push('Application landing titles do not include localized game names.');
if (/<title>简体中文 · ok-ww · 简体中文<\/title>/.test(wwDocs)) failures.push('Docs index title duplicates the locale label.');
if (!/rel="alternate" hreflang="en" href="https:\/\/ok-script\.com\/en\/community\/"/.test(communityChinese)) failures.push('Community pages are missing hreflang alternate links.');
if (!/rel="alternate" hreflang="en" href="https:\/\/ok-ww\.ok-script\.com\/en\/docs\/"/.test(wwDocs)) failures.push('Docs index pages are missing hreflang alternate links.');
if (!/"@type":"WebSite"/.test(rootLanding) || !/"@type":"Offer"/.test(wwLanding)) failures.push('Landing structured data is missing WebSite or free Offer schema.');
if (!/"@type":"CollectionPage"/.test(communityChinese) || !/"@type":"BreadcrumbList"/.test(wwDocs)) failures.push('Community or docs structured data is missing CollectionPage or BreadcrumbList schema.');
if (manifest.projects.some(project => !project.locales.includes('zh-TW'))) failures.push('Projects with Simplified Chinese are missing automatic Traditional Chinese output.');

if (failures.length) {
  console.error([...new Set(failures)].slice(0, 40).join('\n'));
  process.exit(1);
}
console.log(`Validated ${htmlFiles.length} HTML pages and their internal assets.`);
