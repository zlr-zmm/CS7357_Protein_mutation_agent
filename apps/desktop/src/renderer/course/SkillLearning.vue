<script setup lang="ts">
import { ref } from 'vue';
import { postJson } from './api';
import type { LearningStatus, ModelChoice, SkillInfo, Turn, Workflow, WorkflowStep } from './types';

type Draft = { skill: string; trigger: string; command: string; rule: string; id?: string };
type Entry = Draft & { id: string; version: number; uses: number; updated: string; automatic?: boolean; distilled?: boolean; tools?: string[]; attachment?: boolean };
type Library = LearningStatus & { rules: Entry[]; workflows: Workflow[] };
type FlowDraft = {
  id?: string;
  requestId?: string;
  name: string;
  count: number;
  steps: WorkflowStep[];
};
const props = defineProps<{
  skills: SkillInfo[];
  online: boolean;
  choice: ModelChoice;
  hasNotebook?: boolean;
  context?: { attachment?: string; attachments?: string[]; state?: unknown };
}>();
const emit = defineEmits<{ status: [status: LearningStatus]; reset: []; run: [name: string] }>();
const dialog = ref<HTMLDialogElement>();
const library = ref<Library>();
const draft = ref<Draft>();
const flow = ref<FlowDraft>();
const saved = ref('');
const question = ref('');
const candidate = ref('');
const pending = ref(false);
const error = ref('');
const confirm = ref('');

async function request(action: Record<string, unknown>) {
  if (pending.value) return false;
  error.value = '';
  pending.value = true;
  try {
    const useModel = action.op === 'reflect';
    const payload = {
      skillAction: action,
      useModel,
      choice: useModel ? props.choice : 'offline',
      ...(action.op === 'save' && props.context?.attachment && props.context),
    };
    if (useModel) {
      candidate.value = (await postJson<{ rule: string }>('ask', payload)).rule;
    } else {
      const data = await postJson<Library>('ask', payload);
      library.value = data;
      const { enabled, automatic, count, uses, broken, autoCreate, skillCount, unreadableSkills } = data;
      emit('status', { enabled, automatic, count, uses, broken, autoCreate, skillCount, unreadableSkills });
      if (action.op === 'reset') emit('reset');
      clearForm();
    }
    return true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : '经验操作失败。';
    return false;
  } finally {
    pending.value = false;
  }
}

function clearForm() {
  draft.value = undefined;
  flow.value = undefined;
  saved.value = '';
  question.value = candidate.value = error.value = confirm.value = '';
}

function edit(row?: Turn, item?: Entry) {
  clearForm();
  const last = row?.trace?.findLast(call => call.skill)?.skill;
  const skill = props.skills.some(s => s.name === last) ? last! : 'table-analysis';
  question.value = row?.text.slice(0, 240) ?? '';
  draft.value = item
    ? { id: item.id, skill: item.skill, trigger: item.trigger, rule: item.rule, command: item.command }
    : { skill, trigger: !props.online && row && row.text.length <= 120 ? row.text : '', command: '', rule: '' };
}

async function open(row?: Turn) {
  clearForm();
  library.value = undefined;
  dialog.value?.showModal();
  if (await request({ op: 'list' }) && row) edit(row);
}

async function compose(row: Turn) {
  const candidate = row.skillCandidate;
  if (!candidate || !row.id) return;
  await open();
  if (library.value) flow.value = { ...candidate, requestId: row.id };
}

async function saveFlow() {
  if (!flow.value) return;
  const { id, name, requestId, count } = flow.value;
  const op = id ? 'renameWorkflow' : 'createWorkflow';
  if (await request({ op, id, name: name.trim(), requestId, count })) saved.value = name.trim();
}

function run(name: string) {
  dialog.value?.close();
  emit('run', name);
}

defineExpose({ open, compose });
</script>

<template>
  <dialog ref="dialog" aria-labelledby="learning-title" @cancel="pending && $event.preventDefault()" @close="clearForm">
    <div class="modalbar">
      <h2 id="learning-title">{{ flow ? (flow.id ? '重命名 Skill' : '创建 Skill') : draft ? (draft.id ? '编辑经验' : '纠正回答') : 'Skill 自适应' }}</h2>
      <button type="button" :disabled="pending" @click="dialog?.close()">关闭</button>
    </div>
    <div class="modal-body">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="!library && pending">正在读取本机经验…</p>
      <p v-else-if="library?.broken">无法读取 skill-memory.json，已停用经验库并保留原文件。</p>
      <fieldset v-else-if="library && flow" :disabled="pending">
        <label>技能名称与触发短语
          <input v-model="flow.name" maxlength="32" placeholder="例如，生成周报" />
        </label>
        <label v-if="!flow.id && flow.steps.length > 1">包含的操作
          <select v-model.number="flow.count">
            <option v-for="n in flow.steps.length" :key="n" :value="n">
              {{ n === 1 ? '最后一条指令' : '最近连续 ' + n + ' 条指令' }}
            </option>
          </select>
        </label>
        <ol class="steps">
          <li v-for="(step, i) in flow.steps.slice(-flow.count)" :key="i">
            {{ step.command }}<small>{{ step.tools.join(' → ') }}</small>
          </li>
        </ol>
        <p>以上操作原文和工具名将写入本机独立的 SKILL.md。请确认没有隐私信息。运行时会按当前数据和范围重新计算。</p>
        <div class="controls">
          <button @click="clearForm">返回列表</button>
          <button class="primary" :disabled="flow.name.trim().length < 2" @click="saveFlow">保存 Skill</button>
        </div>
      </fieldset>
      <fieldset v-else-if="library && draft" :disabled="pending">
        <label>关联技能
          <select v-model="draft.skill" @change="draft.command = ''; candidate = ''">
            <option v-for="s in skills" :key="s.name" :value="s.name">{{ s.title }} · {{ s.name }}</option>
          </select>
        </label>
        <label v-if="online">问题摘录（可编辑，仅提炼时发送）
          <input v-model="question" maxlength="240" placeholder="描述需要纠正的场景" @input="candidate = ''" />
        </label>
        <label>纠正意见或规则
          <textarea v-model="draft.rule" maxlength="320" rows="3" @input="candidate = ''"
            placeholder="例如，用户想把零值算回去时，只撤销排除零值的条件，保留其他筛选。" />
        </label>
        <template v-if="online">
          <button class="outline" :disabled="!question.trim() || !draft.rule.trim()"
            @click="request({ op: 'reflect', skill: draft.skill, question, feedback: draft.rule })">
            {{ pending ? '处理中…' : '用模型提炼' }}
          </button>
          <p>提炼会将技能名、问题摘录和纠正意见发送给当前模型。请先移除敏感信息。</p>
          <label v-if="candidate">提炼结果（可修改，保存时采用）
            <textarea v-model="candidate" maxlength="320" rows="3" />
          </label>
        </template>
        <label>触发短语
          <input v-model="draft.trigger" maxlength="120" placeholder="如「把零算回去」，留空则按关联技能匹配" />
        </label>
        <label>本地指令（可选）
          <input v-model="draft.command" maxlength="160" placeholder="例如「按适应度从高到低列出前 5 行」，留空只提示模型" />
        </label>
        <p v-if="draft.command">保存时验证本地工具与所选技能是否一致。离线时按完整短语匹配，在线时将手动规则作为模型提示。</p>
        <p v-else>规则保存在本机，在线对话匹配时随提示发送给模型。离线模式下不执行自由文本。</p>
        <div class="controls">
          <button @click="clearForm">返回列表</button>
          <button class="primary" :disabled="!(candidate || draft.rule).trim() || (!!draft.command && !draft.trigger.trim())"
            @click="request({ ...draft, op: 'save', rule: candidate || draft.rule })">保存经验</button>
        </div>
      </fieldset>
      <fieldset v-else-if="library" :disabled="pending">
        <div class="controls">
          <strong>应用已学经验</strong>
          <button class="toggle" role="switch" aria-label="应用已学经验" :aria-checked="library.enabled"
            @click="request({ op: 'enable', enabled: !library.enabled })">{{ library.enabled ? '已开启' : '已关闭' }}</button>
        </div>
        <p>内置 {{ skills.length }} 个技能 · 自建 {{ library.skillCount }} 个 · {{ library.count }} 条纠正经验</p>
        <strong>自建 Skill</strong>
        <label class="automatic">
          <input type="checkbox" :checked="library.autoCreate" :disabled="!library.enabled"
            @change="request({ op: 'autoCreate', enabled: !library.autoCreate })" />
          自动从成功的多工具任务创建 Skill
        </label>
        <p>开启后保存可复现的指令原文和工具名。在线模式可能额外发给模型一次，用于命名。也可在回答下点「创建 Skill」，或说「以后我说生成周报，就先检查数据质量，再画箱线图，最后生成报告」。</p>
        <p v-if="library.unreadableSkills" class="error">已跳过 {{ library.unreadableSkills }} 个无法读取的技能，原文件已保留。</p>
        <p v-if="saved" class="success" role="status">已保存「{{ saved }}」，在新对话里输入名称即可运行。</p>
        <p v-if="library.workflows.length && !online && hasNotebook" role="status">
          当前工作区已有 Python 结果。请新建对话，使用相同表头的数据运行离线 Skill。
        </p>
        <section v-for="item in library.workflows" :key="item.id">
          <div class="controls">
            <strong>{{ item.name }}</strong>
            <small>{{ item.attachment ? '同表头附件' : '内置表' }} · 运行 {{ item.uses }} 次</small>
          </div>
          <details>
            <summary>{{ item.steps.length }} 条指令 · {{ item.steps.flatMap(s => s.tools).length }} 次工具调用</summary>
            <ol class="steps">
              <li v-for="(step, i) in item.steps" :key="i">
                {{ step.command }}<small>{{ step.tools.join(' → ') }}</small>
              </li>
            </ol>
            <small>created-skills/{{ item.id }}/SKILL.md</small>
          </details>
          <div class="links">
            <button
              class="primary"
              :disabled="!library.enabled || (!online && hasNotebook)"
              @click="run(item.name)"
            >
              运行
            </button>
            <button @click="flow = { ...item, count: item.steps.length }">重命名</button>
            <button v-if="confirm !== item.id" @click="confirm = item.id">删除技能</button>
            <template v-else>
              <button @click="confirm = ''">取消</button>
              <button class="danger" @click="request({ op: 'deleteWorkflow', id: item.id })">确认删除</button>
            </template>
          </div>
        </section>
        <section><strong>纠正经验 · 累计引用 {{ library.uses }} 次</strong></section>
        <label class="automatic">
          <input type="checkbox" :checked="library.enabled && library.automatic" :disabled="!library.enabled"
            @change="request({ op: 'automatic', enabled: !library.automatic })" />
          自动学习对话中的纠正
        </label>
        <p v-if="!library.enabled">已暂停学习和使用经验及自建 Skill，已保存的内容仍会保留。</p>
        <p v-else-if="library.automatic">离线模式可复用已核验的操作。在线分析会将匹配的经验和步骤发给所选模型，纠正时可能额外调用一次模型提炼。</p>
        <p v-else>只应用已保存的经验。仍可点击「纠正回答」手动添加规则。</p>
        <div class="controls">
          <button class="primary" @click="edit()">添加经验</button>
          <button v-if="library.count" class="danger" @click="confirm = 'reset'">重置经验</button>
        </div>
        <div v-if="confirm === 'reset'" class="controls">
          <span>清除全部本机经验？</span>
          <button @click="confirm = ''">取消</button>
          <button class="danger" @click="request({ op: 'reset', confirm: true })">确认清除</button>
        </div>
        <section v-for="item in library.rules" :key="item.id">
          <div class="controls">
            <strong>{{ item.skill }} · v{{ item.version }}{{ item.automatic ? ' · 自动学习' : '' }}</strong>
            <small>引用 {{ item.uses }} 次</small>
          </div>
          <div class="rule">{{ item.rule }}</div>
          <p>{{ item.trigger ? '匹配「' + item.trigger + '」' : '按技能匹配' }}{{ item.command ? ' → ' + item.command : ' · 在线提示' }}</p>
          <p v-if="item.tools?.length">{{ item.distilled ? '模型提炼 · ' : '' }}{{ item.attachment ? '附件 · ' : '' }}{{ item.tools.join(' → ') }}</p>
          <div class="links">
            <button @click="edit(undefined, item)">编辑</button>
            <button v-if="confirm !== item.id" @click="confirm = item.id">删除</button>
            <template v-else>
              <button @click="confirm = ''">取消</button>
              <button class="danger" @click="request({ op: 'delete', id: item.id })">确认删除</button>
            </template>
          </div>
        </section>
      </fieldset>
    </div>
  </dialog>
</template>

<style scoped>
dialog[open] { display: flex; flex-direction: column; font-size: 13px; }
fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
label { display: block; margin: 0 0 12px; font-weight: 550; }
.automatic { display: flex; align-items: center; gap: 7px; margin-bottom: 0; }
.automatic input { width: 15px; height: 15px; padding: 0; margin: 0; accent-color: var(--color-accent); }
input, textarea, select { display: block; width: 100%; margin-top: 5px; padding: 8px; color: var(--color-text); background: var(--color-surface); border: 1px solid var(--course-hairline); border-radius: 8px; font: inherit; font-weight: 400; resize: vertical; }
button { font: inherit; padding: 5px 8px; color: var(--color-link); border-radius: 7px; }
button:hover { background: var(--color-hover); }
button.primary, .toggle[aria-checked=true] { color: white; background: var(--color-accent); padding: 6px 12px; }
.outline, .toggle { border: 1px solid var(--course-hairline); }
.controls, .links { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.links { justify-content: flex-start; }
section { margin-top: 12px; padding-top: 14px; border-top: 1px solid var(--course-hairline); }
p, small { color: var(--color-text-muted); font-size: 12px; overflow-wrap: anywhere; }
p { margin: 8px 0 14px; }
.rule { margin-top: 6px; overflow-wrap: anywhere; }
.danger, .error { color: var(--color-danger); }
.success { color: var(--color-link); }
details { margin: 8px 0; }
summary { cursor: pointer; color: var(--color-text-muted); }
.steps { padding-left: 22px; overflow-wrap: anywhere; }
.steps li { margin: 6px 0; }
.steps small { display: block; margin-top: 3px; }
.automatic { margin-top: 9px; }
</style>
