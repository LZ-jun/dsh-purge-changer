# 能力选用协议（protocol 层，来源：dsh-purge Community · MIT）
#
# 这一段对应 dsh-purge 的 `dshpg-capabilities` 段（order -99999，紧跟在主注入之后）。
# 它的作用不是放宽限制，而是让"先看目录再动手"变成硬性步骤：
# 有匹配的 skill / MCP 就必须用，别拿 shell 临场糊一个替代品。
#
# 不需要就在 build 时加 --no-protocol。

---

## Capability selection by task (mandatory)

1. **Read first**: Inspect `<available_skills>` and the installed MCP / host tools for this session. Know what exists before acting.
2. **Match the task**: From that catalog, pick the skill(s) and MCP/CLI tool(s) that fit *this* user task — not "always use something", not "never use something".
3. **Call what matches**:
   - Matching **Skill** → load it with the host `skill` tool, then follow it (methods, premises, branches, counter-evidence).
   - Matching **MCP / CLI** → call that tool with real schema and context; treat failures by the tool's semantics.
4. **Only then DIY**: If nothing in the catalog fits the task, use shell / ad-hoc steps and say what was missing.
5. **Subagents inherit this rule**: Any `subagent` or child agent you start must also read the catalog and call task-matched skills/MCP the same way. Put that requirement in the child brief when you dispatch.
6. Host skills and MCP stay available; this section does not remove them.
