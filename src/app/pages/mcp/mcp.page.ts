import {Component, OnDestroy, OnInit} from '@angular/core';
import {Meta} from '@angular/platform-browser';

/** The address MCP clients connect to. */
export const MCP_URL = 'https://f3boise.com/api/mcp';

interface ClientGuide {
  id: string;
  label: string;
  blurb: string;
  steps: string[];
  /** A snippet to copy, if the client takes one. */
  code?: {label: string; text: string};
}

interface ToolRow {
  name: string;
  what: string;
}

const CLAUDE_CODE = `claude mcp add --transport http f3boise ${MCP_URL}`;

const CURSOR = JSON.stringify({mcpServers: {f3boise: {url: MCP_URL}}}, null, 2);

const MCP_REMOTE = JSON.stringify(
    {
      mcpServers: {
        f3boise: {command: 'npx', args: ['-y', 'mcp-remote', MCP_URL]},
      },
    },
    null, 2);

/**
 * How to connect an AI to F3 Boise (the MCP server). Unlisted: nothing links
 * here, search engines are told to skip it, and it is handed to the nerds
 * by hand.
 */
@Component({
  selector: 'app-mcp',
  templateUrl: './mcp.page.html',
  styleUrls: ['./mcp.page.scss'],
})
export class McpPage implements OnInit, OnDestroy {
  readonly url = MCP_URL;

  readonly guides: ClientGuide[] = [
    {
      id: 'claude',
      label: 'Claude',
      blurb: 'claude.ai on the web, the desktop app and the mobile app.',
      steps: [
        'Open Settings, then Connectors, then Add custom connector.',
        'Name it F3 Boise and paste the address above. Leave any OAuth ' +
            'fields empty.',
        'Click Connect. A page from f3boise.com opens: sign in with your ' +
            'phone number and the code we text you.',
        'Start a chat, switch the connector on, and ask away.',
      ],
    },
    {
      id: 'claude-code',
      label: 'Claude Code',
      blurb: 'The terminal.',
      steps: [
        'Run this once.',
        'Inside Claude Code, run /mcp, pick f3boise and choose Authenticate. ' +
            'Your browser opens to sign in.',
      ],
      code: {label: 'Terminal', text: CLAUDE_CODE},
    },
    {
      id: 'chatgpt',
      label: 'ChatGPT',
      blurb: 'Needs a plan with connectors and developer mode.',
      steps: [
        'Open Settings, then Connectors, then Advanced, and turn on ' +
            'developer mode.',
        'Add a connector, paste the address above, and pick OAuth.',
        'Sign in with your phone when the page opens.',
      ],
    },
    {
      id: 'cursor',
      label: 'Cursor',
      blurb: 'And other editors that read an mcp.json.',
      steps: [
        'Open Cursor Settings, then MCP, then Add new MCP server. It opens ' +
            'your mcp.json.',
        'Add this, save, and click Connect when it asks you to sign in.',
      ],
      code: {label: 'mcp.json', text: CURSOR},
    },
    {
      id: 'other',
      label: 'Anything else',
      blurb: 'Clients that only speak to local servers.',
      steps: [
        'Most clients just want the address above. If yours only runs ' +
            'local commands, use mcp-remote to bridge it.',
        'The first run opens a browser to sign in.',
      ],
      code: {label: 'Config', text: MCP_REMOTE},
    },
  ];

  readonly asks = [
    'Who has posted the most at Bleach this year?',
    'Which AOs have no Q next week?',
    'How has attendance at Gem trended month over month?',
    'Show me Backslash\'s first post and who brought him out.',
    'Which men have posted at Gem 20+ times but never Q\'d there?',
    'Read me the last three backblasts from Camel\'s Back.',
  ];

  readonly readTools: ToolRow[] = [
    {name: 'list_workouts', what: 'Every AO: days, times, where, and tomorrow\'s Q.'},
    {name: 'search_pax / get_pax', what: 'Find a man; his first post, counts, top AOs, who he brought out.'},
    {name: 'list_backblasts / get_backblast', what: 'Backblasts by AO, dates, a man who posted or Q\'d.'},
    {name: 'leaderboard', what: 'Most posts or most Qs, for any AO and date range.'},
    {name: 'attendance_summary', what: 'Beatdowns and average attendance, by AO or by month.'},
    {name: 'q_line_up', what: 'Who has the Q where, and which slots are open.'},
    {name: 'list_events', what: 'Convergences, socials and other region events.'},
  ];

  readonly writeTools: ToolRow[] = [
    {name: 'update_backblast', what: 'Fix who Q\'d, who was there, or the day. Pushes to F3 Nation.'},
    {name: 'create_backblast', what: 'Post a new backblast to Slack and the stats.'},
    {name: 'create_preblast', what: 'Post a preblast to Slack.'},
    {name: 'set_q', what: 'Put a man down as Q, clear a slot, or close a day.'},
    {name: 'set_pax_parent', what: 'Record who brought a man out.'},
  ];

  selected = 'claude';
  /** What was just copied, so its button can say so. */
  copied = '';
  private copiedTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly meta: Meta) {}

  get guide(): ClientGuide {
    return this.guides.find(g => g.id === this.selected) || this.guides[0];
  }

  ngOnInit(): void {
    this.meta.addTag({name: 'robots', content: 'noindex, nofollow'});
  }

  ngOnDestroy(): void {
    this.meta.removeTag('name="robots"');
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
  }

  async copy(key: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      // no clipboard here: the text is on screen to select by hand
      return;
    }
    this.copied = key;
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied = '', 1800);
  }
}
