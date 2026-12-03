import {Component, OnInit} from '@angular/core';

const exiconData = require('../../../assets/exicon.json') as ExiconData;

export interface ExiconCategory {
  _id: string;
  label: string;
  urlSlug: string;
  description?: string;
  imageUrl?: string;
  imageAltText?: string;
}

export interface ExiconAuthor {
  _id: string;
  socials: any[];  // or a more specific type if you know the shape
  name: string;
  imageUrl?: string;
  imageAltText?: string;
  description?: string;
}

export interface ExiconBlogPost {
  _id: string;
  categories: ExiconCategory[];
  tags: any[];  // or string[] if you know they’re just strings
  type: string;
  title: string;
  description: string;
  imageUrl?: string;
  imageAltText?: string;
  blogId: string;
  urlSlug: string;
  updatedAt?: string;
  author: ExiconAuthor;
  publishedAt?: string;
  scheduledAt?: string|null;
  readTimeInMinutes?: number;
  content?: string;
}

export interface ExiconData {
  blogPosts: ExiconBlogPost[];
}

/** One exercise, trimmed to what the page shows and searches. */
interface Entry {
  id: string;
  title: string;
  /** How it's done; empty when the source only repeats the name. */
  description: string;
  categories: string[];
  /** Lowercased title, description and categories, for searching. */
  haystack: string;
}

/** The exercises under one letter of the alphabet. */
interface LetterGroup {
  letter: string;
  entries: Entry[];
}

/** Every entry carries these, so they say nothing about any one of them. */
const BLANKET_CATEGORIES = new Set(['exicon', 'lexicon']);
/** Shorter than this and a description is a name, not an explanation. */
const MIN_HOW_TO = 30;
const LETTERS = '#ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

@Component({
  selector: 'app-exicon',
  templateUrl: './exicon.page.html',
  styleUrls: ['./exicon.page.scss'],
})
export class ExiconPage implements OnInit {
  allExercises: Entry[] = [];       // Full data
  filteredExercises: Entry[] = [];  // After applying search + category filters
  /** The filtered exercises, split up by first letter. */
  groups: LetterGroup[] = [];
  /** Letters that have something under them right now. */
  liveLetters = new Set<string>();
  readonly letters = LETTERS;

  /** Every category with how many exercises carry it, biggest first. */
  categories: Array<{label: string; count: number}> = [];
  selectedCategories: string[] = [];
  searchQuery = '';
  /** Only exercises that come with an explanation. */
  describedOnly = false;
  describedCount = 0;

  ngOnInit() {
    const exercises = this.deduplicateExercises(exiconData.blogPosts);
    this.allExercises =
        exercises.map(post => this.toEntry(post))
            .sort((a, b) => a.title.localeCompare(b.title));
    this.describedCount =
        this.allExercises.filter(entry => entry.description).length;

    const counts = new Map<string, number>();
    for (const entry of this.allExercises) {
      for (const label of entry.categories) {
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
    this.categories =
        Array.from(counts, ([label, count]) => ({label, count}))
            .sort((a, b) => b.count - a.count);

    this.applyAllFilters();
  }

  // Called whenever the user types in the search box
  onSearch(value: string) {
    this.searchQuery = (value || '').toLowerCase().trim();
    this.applyAllFilters();
  }

  clearSearch(input: HTMLInputElement) {
    input.value = '';
    this.onSearch('');
    input.focus();
  }

  isSelected(label: string): boolean {
    return this.selectedCategories.includes(label);
  }

  /** Turn a category filter on or off. */
  toggleCategory(label: string) {
    if (this.isSelected(label)) {
      this.removeCategory(label);
    } else {
      this.addCategory(label);
    }
  }

  addCategory(label: string) {
    // Add the clicked category label to our filters if not already selected
    if (!this.selectedCategories.includes(label)) {
      this.selectedCategories.push(label);
    }
    this.applyAllFilters();
  }

  removeCategory(label: string) {
    this.selectedCategories =
        this.selectedCategories.filter(cat => cat !== label);
    this.applyAllFilters();
  }

  clearCategories() {
    this.selectedCategories = [];
    this.applyAllFilters();
  }

  toggleDescribed() {
    this.describedOnly = !this.describedOnly;
    this.applyAllFilters();
  }

  /** Drop every filter, including what's typed in the search box. */
  resetAll(input: HTMLInputElement) {
    input.value = '';
    this.searchQuery = '';
    this.selectedCategories = [];
    this.describedOnly = false;
    this.applyAllFilters();
  }

  get filtered(): boolean {
    return !!this.searchQuery || this.selectedCategories.length > 0 ||
        this.describedOnly;
  }

  // Apply the text, category and how-to filters, then regroup by letter.
  applyAllFilters() {
    let temp = this.searchQuery ?
        this.allExercises.filter(
            entry => entry.haystack.includes(this.searchQuery)) :
        this.allExercises;

    // An exercise in any of the picked categories stays
    if (this.selectedCategories.length > 0) {
      temp = temp.filter(
          entry =>
              entry.categories.some(c => this.selectedCategories.includes(c)));
    }

    if (this.describedOnly) {
      temp = temp.filter(entry => entry.description);
    }

    this.filteredExercises = temp;

    const byLetter = new Map<string, Entry[]>();
    for (const entry of temp) {
      const first = entry.title.charAt(0).toUpperCase();
      const letter = first >= 'A' && first <= 'Z' ? first : '#';
      const list = byLetter.get(letter) ?? [];
      byLetter.set(letter, list);
      list.push(entry);
    }
    this.groups = LETTERS.filter(letter => byLetter.has(letter))
                      .map(letter => ({letter, entries: byLetter.get(letter)!}));
    this.liveLetters = new Set(byLetter.keys());
  }

  /** Scroll to a letter's section. */
  jumpTo(letter: string) {
    document.getElementById(this.anchor(letter))
        ?.scrollIntoView({behavior: 'smooth', block: 'start'});
  }

  anchor(letter: string): string {
    return `exicon-${letter === '#' ? 'num' : letter}`;
  }

  trackByGroup(index: number, group: LetterGroup): string {
    return group.letter;
  }

  trackByEntry(index: number, entry: Entry): string {
    return entry.id;
  }

  private toEntry(post: ExiconBlogPost): Entry {
    const title = post.title.trim();
    const text = (post.description || '').trim();
    // Most entries only repeat a name where the how-to should be: their own,
    // or another few words that explain nothing
    const description =
        text.toLowerCase() === title.toLowerCase() || text.length < MIN_HOW_TO ?
        '' :
        text;
    const categories =
        post.categories.map(c => c.label)
            .filter(label => !BLANKET_CATEGORIES.has(label.toLowerCase()));
    return {
      id: post._id,
      title,
      description,
      categories,
      haystack: [title, description, ...categories].join('\n').toLowerCase(),
    };
  }

  private deduplicateExercises(posts: ExiconBlogPost[]): ExiconBlogPost[] {
    const map = new Map<string, ExiconBlogPost>();

    for (const post of posts) {
      const key = post.title.toLowerCase();
      const existing = map.get(key);

      if (!existing) {
        map.set(key, post);
      } else {
        // Pick whichever has the longer description
        if ((post.description?.length || 0) >
            (existing.description?.length || 0)) {
          // Combine categories
          post.categories =
              this.mergeCategories(existing.categories, post.categories);
          map.set(key, post);
        } else {
          existing.categories =
              this.mergeCategories(existing.categories, post.categories);
        }
      }
    }
    return Array.from(map.values());
  }

  private mergeCategories(c1: ExiconCategory[], c2: ExiconCategory[]):
      ExiconCategory[] {
    const merged = [...c1];
    for (const cat of c2) {
      if (!merged.some(
              x => x.label.toLowerCase() === cat.label.toLowerCase())) {
        merged.push(cat);
      }
    }
    return merged;
  }
}
