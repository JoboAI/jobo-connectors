/**
 * Wire types for the Jobo public API (https://connect.jobo.world).
 *
 * The API serialises with a snake_case policy for both property names and enum
 * values, so these mirror the wire format exactly rather than idiomatic JS
 * casing — connectors hand these objects straight to platform field mappers and
 * renaming would break every user's saved mapping.
 *
 * Canonical source: Jobo.Enterprise/Modules/Jobo.Enterprise.Shared/Models/Feed/JobDto.cs
 */

export interface JobCompany {
  id: string;
  name: string;
  website: string | null;
  logo_url: string | null;
  summary: string | null;
  industries: string[];
  categories: string[];
  linkedin_url: string | null;
  crunchbase_url: string | null;
  details_url: string | null;
}

export interface JobLocation {
  location: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface JobCompensation {
  min: number | null;
  max: number | null;
  currency: string | null;
  /** hourly | daily | weekly | monthly | yearly | per-diem */
  period: string | null;
}

export interface JobSkill {
  name: string;
  /** hard | soft */
  type: string | null;
}

export interface JobQualificationGroup {
  education: string[];
  certifications: string[];
  skills: JobSkill[];
}

export interface JobQualifications {
  must_have: JobQualificationGroup | null;
  preferred: JobQualificationGroup | null;
}

export interface Job {
  id: string;
  title: string;
  normalized_title: string | null;
  company: JobCompany | null;
  description: string | null;
  summary: string | null;
  listing_url: string | null;
  apply_url: string | null;
  locations: JobLocation[];
  compensation: JobCompensation | null;
  /** Output values are display-cased ("Full-time"), unlike the lowercase filter inputs. */
  employment_type: string | null;
  workplace_type: string | null;
  experience_level: string | null;
  source: string | null;
  created_at: string;
  updated_at: string;
  date_posted: string | null;
  valid_through: string | null;
  qualifications: JobQualifications | null;
  responsibilities: string[];
  benefits: string[];
  is_work_auth_required: boolean | null;
  is_h1b_sponsor: boolean | null;
  is_clearance_required: boolean | null;
}

export interface JobFacet {
  key: string;
  count: number;
  /**
   * Display name, on the occupation facets only ("Healthcare" for the key
   * "healthcare", or an occupation's name for its id).
   */
  name?: string | null;
  /** Key of the level above, on job_subcategories and occupations buckets. */
  parent?: string | null;
}

/** A non-fatal note about the request, e.g. `companies_unmatched`. */
export interface SearchWarning {
  code: string;
  field?: string | null;
  message: string;
  values?: string[] | null;
}

export interface JobSearchResponse {
  jobs: Job[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  facets: Record<string, JobFacet[]>;
  /** Present only when there is something to warn about. */
  warnings?: SearchWarning[] | null;
  /** Company-filter diagnostics, present only when `companies` was sent. */
  filters?: Record<string, unknown> | null;
}

/** `POST /api/webhooks`: new jobs matching `filters` are posted to `url`. */
export interface CreateJobWebhookRequest {
  /** Public HTTPS URL. Registering one again updates its webhook. */
  url: string;
  /** Only `jobs.new`, which is also the default. */
  event?: "jobs.new";
  name?: string;
  /** A search body, from `toJobSearchBody()`. At least one filter, and no `discovered_*`. */
  filters: JobSearchRequest;
  /** Most jobs to deliver, and bill, in a UTC day. The API's default is 500. */
  max_jobs_per_day?: number;
  /** Newest matches of the last 7 days to deliver at once, 0 to 25, to test a receiver. */
  send_recent?: number;
}

export interface JobWebhook {
  id: string;
  name: string | null;
  event: string;
  url: string;
  status: "active" | "daily_limit" | "payment_required" | "failing" | "disabled";
  /** Why it is not active, and what to do about it. */
  status_detail: string | null;
  filters: JobSearchRequest;
  max_jobs_per_day: number;
  jobs_delivered_today: number;
  jobs_delivered: number;
  last_delivered_at: string | null;
  created_at: string;
}

export interface CreatedJobWebhook extends JobWebhook {
  /** Signs every delivery. Returned only here. */
  signing_secret: string;
  matched_last_7_days: number;
  warnings: SearchWarning[];
}

/** The body of a delivery. */
export interface JobWebhookDelivery {
  /** The same for a repeat of the same jobs. */
  delivery_id: string;
  event: string;
  webhook: { id: string; name: string | null };
  jobs: Job[];
}

export interface JobFeedResponse {
  jobs: Job[];
  next_cursor: string | null;
  has_more: boolean;
  estimated_total?: number;
}

export interface ExpiredJobIdsResponse {
  job_ids: string[];
  next_cursor: string | null;
  has_more: boolean;
}

/**
 * Connector filter values, keyed exactly by `JOB_SEARCH_FILTERS` keys.
 * `toJobSearchBody()` turns them into a `POST /api/jobs/search` body.
 */
export interface JobSearchFilters {
  q?: string;
  location?: string;
  sources?: string[];
  companies?: string[];
  exclude_companies?: string[];
  work_model?: string[];
  employment_type?: string[];
  experience_level?: string[];
  language?: string[];
  skills?: string[];
  exclude_skills?: string[];
  industries?: string[];
  exclude_industries?: string[];
  company_categories?: string[];
  exclude_company_categories?: string[];
  /** false leaves out staffing-agency jobs; true returns only theirs. */
  company_is_agency?: boolean;
  job_categories?: string[];
  exclude_job_categories?: string[];
  job_subcategories?: string[];
  exclude_job_subcategories?: string[];
  occupation_ids?: string[];
  exclude_occupation_ids?: string[];
  min_salary_usd?: number;
  max_salary_usd?: number;
  posted_after?: string;
  posted_before?: string;
  discovered_after?: string;
  discovered_before?: string;
  search_description?: boolean;
  sort?: SearchSortValue;
  description_format?: DescriptionFormatValue;
}

export type SearchSortValue = "relevance" | "discovered_asc" | "discovered_desc";
export type DescriptionFormatValue = "markdown" | "html" | "enhanced" | "enhanced_html";

/** An include/exclude filter on `POST /api/jobs/search` and `POST /api/jobs/feed`. */
export interface IncludeExclude {
  include?: string[];
  exclude?: string[];
}

/** Body accepted by `POST /api/jobs/search`. */
export interface JobSearchRequest {
  queries?: string[];
  search_description?: boolean;
  locations?: string[];
  sources?: string[];
  skills?: IncludeExclude;
  companies?: IncludeExclude;
  industries?: IncludeExclude;
  company_categories?: IncludeExclude;
  /** false leaves out staffing-agency jobs; true returns only theirs. */
  company_is_agency?: boolean;
  job_categories?: IncludeExclude;
  job_subcategories?: IncludeExclude;
  occupation_ids?: IncludeExclude;
  work_models?: string[];
  employment_types?: string[];
  experience_levels?: string[];
  languages?: string[];
  salary_usd?: { min?: number; max?: number };
  posted_after?: string;
  posted_before?: string;
  discovered_after?: string;
  discovered_before?: string;
  sort?: SearchSortValue;
  page?: number;
  page_size?: number;
  /** Tri-state like the GET parameter: omitted = default subset, [] = none. */
  include_facets?: string[];
  /** Omitted = full job, [] = core fields only, a list = core plus those. */
  include_fields?: string[];
  description_format?: DescriptionFormatValue;
}

/** Query parameters accepted by `GET /api/jobs`. */
export interface JobSearchParams {
  q?: string;
  location?: string;
  sources?: string[];
  work_model?: string[];
  employment_type?: string[];
  experience_level?: string[];
  posted_after?: string;
  posted_before?: string;
  discovered_after?: string;
  discovered_before?: string;
  min_salary_usd?: number;
  max_salary_usd?: number;
  skills?: string[];
  industries?: string[];
  /**
   * Facet names to include (work_model | experience_level | employment_type |
   * sources | industries | skills). The API treats this as tri-state: omitted →
   * its default subset, `[]` → no facets, list → exactly those. It is NOT a
   * boolean — `include_facets=true` would be parsed as a facet literally named
   * "true" and silently disable facets.
   */
  include_facets?: string[];
  include_fields?: string[];
  search_description?: boolean;
  page?: number;
  page_size?: number;
}

/** Body accepted by `POST /api/jobs/feed`. */
export interface JobFeedParams {
  locations?: Array<{ country?: string; region?: string; city?: string }>;
  sources?: string[];
  work_models?: string[];
  employment_types?: string[];
  experience_levels?: string[];
  languages?: string[];
  exclude_sources?: string[];
  exclude_work_models?: string[];
  exclude_employment_types?: string[];
  exclude_experience_levels?: string[];
  exclude_languages?: string[];
  companies?: IncludeExclude;
  job_categories?: IncludeExclude;
  job_subcategories?: IncludeExclude;
  occupation_ids?: IncludeExclude;
  industries?: IncludeExclude;
  company_primary_industries?: IncludeExclude;
  company_categories?: IncludeExclude;
  company_sizes?: IncludeExclude;
  company_revenues?: IncludeExclude;
  /** false leaves out staffing-agency jobs; true returns only theirs. */
  company_is_agency?: boolean;
  posted_after?: string;
  /** Also re-deliver jobs reactivated on or after posted_after. */
  include_reactivated?: boolean;
  description_format?: DescriptionFormatValue;
  updated_after?: string;
  stable_scan?: boolean;
  cursor?: string;
  batch_size?: number;
}

/**
 * Canonical filter vocabulary served by `GET /api/connectors/filters`.
 * Enum values come from the backend's SearchFieldKeys, so they are by
 * construction the values the exact-match filter hits; `sources` is the live
 * provider list with per-source job counts.
 */
export interface ConnectorFiltersResponse {
  enums: ConnectorFilterEnums;
  sources: JobFacet[];
}

export interface ConnectorFilterEnums {
  work_models: string[];
  employment_types: string[];
  experience_levels: string[];
}

/**
 * One real company from `GET /api/connectors/companies/suggest`. The catalog
 * holds one row per career-site board, so a company is every board sharing
 * its name and website. Send all of `ids` as `companies` filter values; the
 * name would also match every other company called that.
 */
export interface CompanySuggestion {
  /** The board with the most live jobs, for single-value pickers. */
  id: string;
  ids: string[];
  name: string;
  domain: string | null;
  logo_url: string | null;
  /** HQ country, ISO 3166-1 alpha-2. */
  country: string | null;
  /** Live jobs across `ids`; null when the count was unavailable. */
  job_count: number | null;
}

/** Response of `GET /api/connectors/companies/suggest`. */
export interface SuggestCompaniesResponse {
  suggestions: CompanySuggestion[];
}

/** One occupation in `GET /api/occupations`. */
export interface OccupationItem {
  /** The `occupation_ids` filter value: `esco:<uuid>` or `jobo:<slug>`. */
  id: string;
  name: string;
  isco_code?: string | null;
  onet_soc_codes?: string[];
}

export interface OccupationSubcategory {
  /** The `job_subcategories` filter value, e.g. "Nursing". */
  name: string;
  occupations: OccupationItem[];
}

export interface OccupationCategory {
  /** The `job_categories` filter value, e.g. "Healthcare". */
  name: string;
  subcategories: OccupationSubcategory[];
}

/** Response of `GET /api/occupations` (404 until occupations are published). */
export interface OccupationTaxonomyResponse {
  version: string;
  categories: OccupationCategory[];
}

/** Response of `GET /api/connectors/filter-options/{facet}`. */
export interface FilterOptionsResponse {
  facet: string;
  options: JobFacet[];
}

/**
 * One Photon-normalized location suggestion. Picked values carry the exact
 * city/region/country labels the job index stores, so a stored filter always
 * matches what search matches.
 */
export interface LocationSuggestion {
  city: string | null;
  region: string | null;
  country: string | null;
  latitude: number | null;
  longitude: number | null;
  display_name: string | null;
  country_code: string | null;
}

/** Response of `GET /api/connectors/locations/suggest`. */
export interface SuggestLocationsResponse {
  suggestions: LocationSuggestion[];
}

/** The company a hiring signal is about, as it was when the signal fired. */
export interface HiringSignalCompany {
  id: string;
  name: string | null;
  /** Website host without `www.`. */
  domain: string | null;
  country_code: string | null;
  size: string | null;
  /** Primary industry. */
  industry: string | null;
  industries: string[];
  categories: string[];
  /** Staffing agency: its postings are its clients' hiring. */
  is_agency: boolean;
  /** Latest funding round, e.g. "Series A". Absent when unknown. */
  funding_stage?: string | null;
  founded_year?: number | null;
}

/**
 * What a signal is about, in one shape for every type. A field the type does
 * not carry is empty or absent.
 */
export interface HiringSignalFocus {
  /** Job categories, lower-cased. */
  functions: string[];
  title?: string | null;
  occupation?: string | null;
  /** junior | mid | senior | director | vp | c_level | executive */
  seniority?: string | null;
  /** Skills or technologies, lower-cased. */
  topics: string[];
  topic_category?: string | null;
  job_countries: string[];
  job_regions: string[];
  job_cities: string[];
}

/**
 * One event at one company, detected from its job postings.
 *
 * Canonical source: Jobo.Enterprise.External.Api/Models/HiringSignalModels.cs
 */
export interface HiringSignal {
  id: string;
  /** One of `SIGNAL_TYPES`. More may be added: ignore a type you do not know. */
  type: string;
  /** The UTC day the signal was detected for, `yyyy-MM-dd`. */
  detected_on: string;
  /** When the signal was first stored. It is what `created_after` compares. */
  created_at: string;
  window_start: string;
  window_end: string;
  /** 1 to 100. Comparable between signals of the same type only. */
  strength: number;
  company: HiringSignalCompany;
  /** The facts behind the signal. They differ by type. */
  details: Record<string, unknown>;
  focus: HiringSignalFocus;
  /** Up to five jobs behind the signal; read one with `getJob`. */
  evidence_job_ids: string[];
}

/** Response of `GET /api/signals` and `GET /api/companies/{id}/signals`: newest detection day first. */
export interface HiringSignalListResponse {
  signals: HiringSignal[];
  /** Absent on the last page. */
  next_cursor?: string | null;
  has_more: boolean;
}

/**
 * Filters of `GET /api/signals`, keyed exactly by `HIRING_SIGNAL_FILTERS`
 * keys. Every filter is optional and combines with AND; a list matches any of
 * its values. `toSignalsQuery()` turns them into the query string.
 */
export interface HiringSignalFilters {
  types?: string[];
  domains?: string[];
  company_ids?: string[];
  exclude_domains?: string[];
  countries?: string[];
  company_sizes?: string[];
  industries?: string[];
  categories?: string[];
  funding_stages?: string[];
  founded_after?: number;
  exclude_agencies?: boolean;
  functions?: string[];
  roles?: string[];
  seniority?: string[];
  technologies?: string[];
  skills?: string[];
  technology_categories?: string[];
  job_countries?: string[];
  job_regions?: string[];
  job_cities?: string[];
  min_strength?: number;
  min_new_jobs?: number;
  min_days_open?: number;
  reposted_only?: boolean;
  /** `yyyy-MM-dd`, inclusive. */
  detected_after?: string;
  /** `yyyy-MM-dd`, inclusive. */
  detected_before?: string;
  /** ISO 8601 instant, exclusive. */
  created_after?: string;
}

/** The filters `GET /api/companies/{id}/signals` takes. */
export type CompanySignalFilters = Pick<
  HiringSignalFilters,
  "types" | "min_strength" | "detected_after" | "detected_before" | "created_after"
>;

/**
 * Signals per page (1 to 200, default 50), the order of the pages, and the
 * previous page's `next_cursor`. A cursor continues the `sort` it was issued
 * under; sent with the other one the API answers `400`.
 */
export interface HiringSignalPaging {
  limit?: number;
  /** One of `SIGNAL_SORTS`. Left out, the API uses `detected_desc`. */
  sort?: "detected_desc" | "created_asc";
  cursor?: string;
}

/**
 * Metering and throttling signals lifted off the response headers.
 *
 * Every connector is expected to surface these in whatever run-log the host
 * platform provides — a user who sees "this run cost 75 credits" once will never
 * be surprised by an invoice.
 */
export interface UsageInfo {
  creditsRequired: number | null;
  creditsDeducted: number | null;
  creditsBalance: number | null;
  rateLimitLimit: number | null;
  rateLimitRemaining: number | null;
  rateLimitResetUnix: number | null;
  rateLimitGroup: string | null;
  quotaLimit: number | null;
  quotaRemaining: number | null;
  totalCount: number | null;
}

export interface Result<T> {
  data: T;
  usage: UsageInfo;
  /**
   * When the API answered, from the response's `Date` header, as an ISO
   * timestamp. Null when the host's transport did not pass the header on.
   * Job timestamps are the API's clock, so this is the "now" to compare them
   * with: the host's own clock may be minutes off.
   */
  serverTime?: string | null;
}
