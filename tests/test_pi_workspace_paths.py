"""Exercise native file deployment in temporary document projects."""
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import kunglao_upgrade as upgrade


@pytest.fixture
def init(monkeypatch):
    monkeypatch.setenv('KUNGLAO_RUNTIME', 'pi')
    return upgrade._init_mod()


@pytest.mark.parametrize('mode', ['init', 'upgrade'])
@pytest.mark.parametrize('existing', ['none', 'legacy', 'pi', 'both'])
def test_config(tmp_path, init, mode, existing):
    legacy = tmp_path / '.mcp.json'
    pi = tmp_path / '.pi/mcp.json'
    if existing in ('legacy', 'both'):
        legacy.write_bytes(b'{"mcpServers":{"legacy":{"enabled":false}}}')
    if existing in ('pi', 'both'):
        pi.parent.mkdir()
        pi.write_bytes(b'{"mcpServers": {}, "keep":true}\n')
    before = {p:p.read_bytes() for p in (legacy, pi) if p.exists()}
    for _ in range(2):
        if mode == 'init':
            init.scaffold_mcp(tmp_path)
        else:
            assert 'warn' not in upgrade._item_mcp_refresh(tmp_path, False)
        assert all(p.read_bytes() == data for p,data in before.items())
        if pi not in before:
            assert json.loads(pi.read_bytes()) == {'mcpServers': {}}
        before = {p:p.read_bytes() for p in (legacy, pi)}


def test_native_roles(tmp_path, init):
    pi = tmp_path / '.pi/agents'
    names = {p.name for p in (ROOT / '.pi/agents').glob('*.md')}
    assert len(names) == 5
    upgrade._item_agents_refresh(tmp_path, True)
    upgrade._item_mcp_refresh(tmp_path, True)
    assert not list(tmp_path.iterdir())
    init._deploy_agents(tmp_path)
    assert {p.name for p in pi.iterdir()} == names
    local = pi / 'local-notes.md'
    local.write_bytes(b'custom')
    legacy = tmp_path / '.claude/agents'
    legacy.mkdir(parents=True)
    for name in names:
        (pi / name).write_bytes(b'previous version')
        (legacy / name).write_bytes(b'preserve')
    assert 'warn' not in upgrade._item_agents_refresh(tmp_path, False)
    for name in names:
        assert (pi / name).read_bytes() == (ROOT / '.pi/agents' / name).read_bytes()
        assert (legacy / name).read_bytes() == b'preserve'
    assert local.read_bytes() == b'custom'
    assert 'noop' in upgrade._item_agents_refresh(tmp_path, False)


ANSWERS = dict(goal_verbatim='Review meeting notes', success_criterion='Check headings',
               verification_method='manual')


@pytest.fixture
def document(tmp_path, monkeypatch, init):
    home = tmp_path / 'home'
    home.mkdir()
    monkeypatch.setenv('HOME', str(home))
    monkeypatch.setenv('USERPROFILE', str(home))
    monkeypatch.setattr(Path, 'home', lambda: home)
    ws = tmp_path / 'meeting notes'
    ws.mkdir()
    (ws / 'task_spec.yaml').write_text(json.dumps(ANSWERS))
    (ws / 'notes').mkdir()
    (ws / 'notes/summary.md').write_bytes(b'# Meeting minutes\n')
    (ws / '.claude/agents').mkdir(parents=True)
    (ws / '.claude/agents/custom.md').write_bytes(b'preserve')
    (ws / '.mcp.json').write_bytes(b'{"mcpServers":{"legacy":{"enabled":false}}}')
    init.write_claudemd(ws, 'notes.md', '0' * 64, deployed=True)
    upgrade.template_version.stamp_workspace(ws)
    return ws


def files(ws):
    return {p.relative_to(ws).as_posix():p.read_bytes() for p in ws.rglob('*')
            if p.is_file() and '.git' not in p.parts}


@pytest.mark.parametrize('origin', ['0.1.2', '0.1.3', '0.1.4', '0.1.5.post2',
                                    '0.1.6-rc4', 'current'])
def test_document_upgrade(document, init, origin):
    ws = document
    if origin != 'current':
        upgrade.template_version.stamp_workspace(ws, version=origin)
    before = files(ws)
    plan = []
    assert upgrade.upgrade(ws, True, plan) == 0
    assert files(ws) == before and not (ws / '.git').exists()
    assert sum(i['name'].startswith('mcp_refresh') for i in plan) == 1
    assert sum(i['name'].startswith('agents_refresh') for i in plan) == 1
    assert upgrade.upgrade(ws) == 0
    assert upgrade.template_version.read_workspace_version(ws) == upgrade.template_version.read_skill_version()
    after = files(ws)
    assert {k:v for k,v in after.items() if k.startswith('.claude/')} == {'.claude/agents/custom.md':b'preserve'}
    for name in ('notes/summary.md', '.mcp.json', 'task_spec.yaml'):
        assert after[name] == before[name]
    assert json.loads(after['.pi/mcp.json']) == {'mcpServers':{}}
    for name in init.PI_CORE_AGENTS:
        assert after['.pi/agents/'+name] == (ROOT / '.pi/agents' / name).read_bytes()
    assert upgrade.upgrade(ws) == 0
    assert files(ws) == after


def test_pending_preview(document):
    spec = document / 'task_spec.yaml'
    spec.write_bytes(b'{}')
    before = files(document)
    assert upgrade.upgrade(document, True, resolve=ANSWERS) == 0
    assert files(document) == before
    assert upgrade.upgrade(document) == upgrade.RC_ANCHORS_PENDING
    assert not (document / '.pi').exists()


def test_newer_untouched(document):
    upgrade.template_version.stamp_workspace(document, version='99.0.0')
    before = files(document)
    assert upgrade.upgrade(document) == 0
    assert files(document) == before


def test_pi_rollback(document, monkeypatch, init):
    ws = document
    upgrade.template_version.stamp_workspace(ws, version='0.1.6-rc4')
    before = files(ws)
    def fail(_ws):
        raise OSError('simulated write failure')
    monkeypatch.setattr(init, '_deploy_agents', fail)
    assert upgrade.upgrade(ws) == upgrade.RC_INCOMPLETE
    assert all(files(ws)[k] == v for k,v in before.items())
    assert not (ws / '.pi/mcp.json').exists()


def test_dirty_repair_refused(document, init):
    assert upgrade.upgrade(document) == 0
    role = document / '.pi/agents' / init.PI_CORE_AGENTS[0]
    role.write_bytes(b'uncommitted edit')
    assert upgrade.upgrade(document) == upgrade.RC_DIRTY_WORKSPACE
    assert role.read_bytes() == b'uncommitted edit'


def test_legacy_install_not_used(document, init):
    (document / '.claude/pyproject.toml').write_bytes(b'')
    old = (document / 'CLAUDE.md').read_text(encoding='utf-8')
    assert (document / '.claude').as_posix() not in old
    rebuilt = upgrade._build_current_frame(document, old, None)
    assert (document / '.claude').as_posix() not in rebuilt


def test_snapshot_hint_quotes_spaces(document, capsys):
    upgrade._print_git_banner(document)
    assert capsys.readouterr().out.count(f"git -C '{document.as_posix()}' ") == 3


def test_equivalent_rc(document, init):
    version = upgrade.template_version.read_skill_version()
    upgrade.template_version.stamp_workspace(document, version=version.replace('-rc', 'rc'))
    assert upgrade.upgrade(document) == 0
    assert (document / '.pi/mcp.json').is_file()
