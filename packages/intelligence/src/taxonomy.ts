import { keywordKey } from './normalize';

/**
 * Curated starter taxonomy of technology and HR terms (§7.3).
 *
 * - `aliases` are EQUIVALENT surface forms (acronyms, spellings): "k8s" is Kubernetes.
 * - `broader` points to parent concepts (directional): FastAPI is narrower than Python. Hierarchy is NOT
 *   equivalence — evidence for FastAPI is not evidence for every Python requirement.
 * - `related` concepts are adjacent, never equivalent: Docker is related to Kubernetes but does not prove it.
 * - `caseSensitive` lists forms that only match in running text with exact case (ambiguous words such as "Go").
 *
 * The taxonomy is versioned; changing it can change requirement canonicalization, so bump the version.
 */
export const TAXONOMY_VERSION = 'taxonomy-2026-11-30.1';

export type TermCategory =
  | 'language'
  | 'framework'
  | 'ai_ml'
  | 'data'
  | 'database'
  | 'cloud'
  | 'devops'
  | 'practice'
  | 'design'
  | 'hr'
  | 'business'
  | 'soft_skill'
  | 'credential';

export type TaxonomyTerm = {
  id: string;
  canonical: string;
  category: TermCategory;
  aliases: readonly string[];
  broader: readonly string[];
  related: readonly string[];
  caseSensitive: readonly string[];
};

type Rel = { broader?: string[]; related?: string[]; caseSensitive?: string[] };

const RAW: [string, string, TermCategory, string[], Rel?][] = [
  // Languages
  ['python', 'Python', 'language', ['Python 3', 'Python3']],
  ['javascript', 'JavaScript', 'language', ['JS', 'ECMAScript', 'ES6'], { related: ['typescript'] }],
  ['typescript', 'TypeScript', 'language', ['TS'], { related: ['javascript'], caseSensitive: ['TS'] }],
  ['java', 'Java', 'language', ['Java 17', 'Java SE'], { related: ['kotlin'] }],
  ['kotlin', 'Kotlin', 'language', []],
  ['scala', 'Scala', 'language', []],
  ['go', 'Go', 'language', ['Golang'], { caseSensitive: ['Go'] }],
  ['rust', 'Rust', 'language', []],
  ['c', 'C', 'language', ['C language', 'ANSI C'], { caseSensitive: ['C'] }],
  ['cpp', 'C++', 'language', ['CPP', 'C plus plus'], { related: ['c'] }],
  ['csharp', 'C#', 'language', ['C sharp', 'CSharp']],
  ['ruby', 'Ruby', 'language', []],
  ['php', 'PHP', 'language', []],
  ['swift', 'Swift', 'language', [], { broader: ['ios'] }],
  ['objective_c', 'Objective-C', 'language', ['ObjC'], { broader: ['ios'] }],
  ['r_lang', 'R', 'language', ['R language', 'R programming'], { caseSensitive: ['R'] }],
  [
    'sql',
    'SQL',
    'language',
    ['Structured Query Language', 'T-SQL', 'PL/SQL'],
    { related: ['relational_db'] },
  ],
  ['bash', 'Bash', 'language', ['shell scripting', 'Bash scripting'], { related: ['linux'] }],
  ['matlab', 'MATLAB', 'language', []],
  ['dart', 'Dart', 'language', [], { related: ['flutter'] }],
  ['elixir', 'Elixir', 'language', []],
  ['haskell', 'Haskell', 'language', []],
  // Frameworks & libraries
  ['react', 'React', 'framework', ['React.js', 'ReactJS'], { broader: ['javascript', 'frontend'] }],
  ['nextjs', 'Next.js', 'framework', ['NextJS', 'Next js'], { broader: ['react'] }],
  ['vue', 'Vue.js', 'framework', ['Vue', 'VueJS'], { broader: ['javascript', 'frontend'] }],
  ['angular', 'Angular', 'framework', [], { broader: ['typescript', 'frontend'] }],
  ['svelte', 'Svelte', 'framework', [], { broader: ['javascript', 'frontend'] }],
  ['nodejs', 'Node.js', 'framework', ['NodeJS', 'Node js'], { broader: ['javascript', 'backend'] }],
  ['express', 'Express.js', 'framework', ['ExpressJS'], { broader: ['nodejs'] }],
  ['django', 'Django', 'framework', [], { broader: ['python', 'backend'] }],
  ['flask', 'Flask', 'framework', [], { broader: ['python', 'backend'] }],
  ['fastapi', 'FastAPI', 'framework', ['Fast API'], { broader: ['python', 'backend'] }],
  [
    'spring_boot',
    'Spring Boot',
    'framework',
    ['Spring Framework', 'SpringBoot'],
    { broader: ['java', 'backend'] },
  ],
  ['rails', 'Ruby on Rails', 'framework', ['Rails', 'RoR'], { broader: ['ruby', 'backend'] }],
  ['dotnet', '.NET', 'framework', ['dotnet', '.NET Core', 'ASP.NET'], { related: ['csharp'] }],
  ['laravel', 'Laravel', 'framework', [], { broader: ['php'] }],
  ['flutter', 'Flutter', 'framework', [], { broader: ['mobile_dev'] }],
  ['react_native', 'React Native', 'framework', [], { broader: ['mobile_dev'], related: ['react'] }],
  ['graphql', 'GraphQL', 'framework', [], { related: ['rest_api'] }],
  [
    'rest_api',
    'REST APIs',
    'practice',
    ['REST', 'RESTful', 'RESTful APIs', 'REST API', 'RESTful API'],
    {
      broader: ['api_design'],
    },
  ],
  ['grpc', 'gRPC', 'framework', [], { related: ['microservices'] }],
  ['pandas', 'pandas', 'data', [], { broader: ['python', 'data_analysis'] }],
  ['numpy', 'NumPy', 'data', [], { broader: ['python'] }],
  // AI / ML
  ['ai', 'Artificial intelligence', 'ai_ml', ['AI', 'A.I.']],
  ['ml', 'Machine learning', 'ai_ml', ['ML'], { broader: ['ai'] }],
  ['deep_learning', 'Deep learning', 'ai_ml', ['DL', 'neural networks'], { broader: ['ml'] }],
  ['genai', 'Generative AI', 'ai_ml', ['GenAI', 'Gen AI'], { broader: ['ai'] }],
  [
    'llm',
    'Large language models',
    'ai_ml',
    ['LLM', 'LLMs', 'large language model'],
    {
      broader: ['genai', 'nlp'],
    },
  ],
  ['nlp', 'Natural language processing', 'ai_ml', ['NLP'], { broader: ['ml'] }],
  ['computer_vision', 'Computer vision', 'ai_ml', ['image recognition'], { broader: ['ml'] }],
  [
    'rag',
    'Retrieval-augmented generation',
    'ai_ml',
    ['RAG', 'retrieval augmented generation'],
    {
      broader: ['llm'],
      related: ['vector_db', 'vector_search', 'embeddings', 'langchain', 'llamaindex'],
    },
  ],
  ['prompt_engineering', 'Prompt engineering', 'ai_ml', ['prompt design'], { broader: ['llm'] }],
  ['fine_tuning', 'Fine-tuning', 'ai_ml', ['finetuning', 'model fine-tuning'], { broader: ['llm'] }],
  [
    'embeddings',
    'Embeddings',
    'ai_ml',
    ['text embeddings', 'vector embeddings'],
    {
      related: ['vector_db', 'vector_search'],
    },
  ],
  [
    'vector_db',
    'Vector databases',
    'database',
    ['vector database', 'vector store', 'vector stores'],
    {
      related: ['vector_search'],
    },
  ],
  [
    'vector_search',
    'Vector search',
    'ai_ml',
    ['vector retrieval', 'similarity search'],
    {
      related: ['vector_db'],
    },
  ],
  ['pinecone', 'Pinecone', 'database', [], { broader: ['vector_db'] }],
  ['weaviate', 'Weaviate', 'database', [], { broader: ['vector_db'] }],
  ['pgvector', 'pgvector', 'database', [], { broader: ['vector_db'], related: ['postgresql'] }],
  ['faiss', 'FAISS', 'ai_ml', [], { broader: ['vector_search'] }],
  ['chroma', 'Chroma', 'database', ['ChromaDB'], { broader: ['vector_db'] }],
  ['langchain', 'LangChain', 'ai_ml', [], { broader: ['llm'] }],
  ['llamaindex', 'LlamaIndex', 'ai_ml', ['Llama Index'], { broader: ['llm'] }],
  ['openai_api', 'OpenAI API', 'ai_ml', [], { broader: ['llm'] }],
  ['huggingface', 'Hugging Face', 'ai_ml', ['HuggingFace', 'Hugging Face Transformers'], { broader: ['ml'] }],
  ['pytorch', 'PyTorch', 'ai_ml', ['Torch'], { broader: ['deep_learning', 'python'] }],
  ['tensorflow', 'TensorFlow', 'ai_ml', ['TF2'], { broader: ['deep_learning'] }],
  ['keras', 'Keras', 'ai_ml', [], { broader: ['deep_learning'] }],
  ['scikit_learn', 'scikit-learn', 'ai_ml', ['sklearn'], { broader: ['ml', 'python'] }],
  ['mlops', 'MLOps', 'ai_ml', ['ML Ops', 'machine learning operations'], { related: ['ml', 'devops'] }],
  ['ai_agents', 'AI agents', 'ai_ml', ['LLM agents', 'agentic AI', 'agentic systems'], { broader: ['llm'] }],
  [
    'llm_evaluation',
    'LLM evaluation',
    'ai_ml',
    ['evals', 'LLM evals', 'model evaluation'],
    { broader: ['llm'] },
  ],
  [
    'reinforcement_learning',
    'Reinforcement learning',
    'ai_ml',
    ['RL'],
    {
      broader: ['ml'],
      caseSensitive: ['RL'],
    },
  ],
  // Data
  ['spark', 'Apache Spark', 'data', ['Spark', 'PySpark'], { broader: ['data_engineering'] }],
  ['hadoop', 'Hadoop', 'data', ['Apache Hadoop'], { related: ['spark'] }],
  ['kafka', 'Apache Kafka', 'data', ['Kafka'], { related: ['event_driven'] }],
  ['airflow', 'Apache Airflow', 'data', ['Airflow'], { related: ['etl', 'dbt'] }],
  ['dbt', 'dbt', 'data', ['data build tool'], { related: ['etl'] }],
  [
    'etl',
    'ETL',
    'data',
    ['ELT', 'extract transform load', 'data pipelines', 'data pipeline'],
    {
      broader: ['data_engineering'],
    },
  ],
  ['data_engineering', 'Data engineering', 'data', []],
  ['data_science', 'Data science', 'data', [], { related: ['ml', 'statistics'] }],
  ['data_analysis', 'Data analysis', 'data', ['data analytics']],
  [
    'data_viz',
    'Data visualization',
    'data',
    ['data visualisation'],
    {
      broader: ['data_analysis'],
    },
  ],
  ['tableau', 'Tableau', 'data', [], { broader: ['data_viz'] }],
  ['power_bi', 'Power BI', 'data', ['PowerBI'], { broader: ['data_viz'] }],
  ['excel', 'Microsoft Excel', 'data', ['Excel', 'MS Excel'], { broader: ['data_analysis'] }],
  ['snowflake', 'Snowflake', 'data', [], { broader: ['data_warehouse'] }],
  ['bigquery', 'BigQuery', 'data', ['Big Query', 'Google BigQuery'], { broader: ['data_warehouse', 'gcp'] }],
  ['redshift', 'Amazon Redshift', 'data', ['Redshift'], { broader: ['data_warehouse', 'aws'] }],
  ['databricks', 'Databricks', 'data', [], { related: ['spark'] }],
  ['data_warehouse', 'Data warehousing', 'data', ['data warehouse', 'data warehouses']],
  ['statistics', 'Statistics', 'data', ['statistical analysis', 'statistical modeling']],
  [
    'ab_testing',
    'A/B testing',
    'data',
    ['AB testing', 'split testing'],
    {
      related: ['statistics'],
    },
  ],
  // Databases
  ['postgresql', 'PostgreSQL', 'database', ['Postgres', 'psql', 'Postgre'], { broader: ['relational_db'] }],
  ['mysql', 'MySQL', 'database', [], { broader: ['relational_db'] }],
  ['sqlite', 'SQLite', 'database', [], { broader: ['relational_db'] }],
  ['sql_server', 'Microsoft SQL Server', 'database', ['SQL Server', 'MSSQL'], { broader: ['relational_db'] }],
  ['oracle_db', 'Oracle Database', 'database', ['Oracle DB'], { broader: ['relational_db'] }],
  ['mongodb', 'MongoDB', 'database', ['Mongo'], { broader: ['nosql'] }],
  ['redis', 'Redis', 'database', [], { broader: ['nosql'] }],
  ['elasticsearch', 'Elasticsearch', 'database', ['Elastic Search'], { related: ['vector_search'] }],
  ['dynamodb', 'Amazon DynamoDB', 'database', ['DynamoDB'], { broader: ['nosql', 'aws'] }],
  ['cassandra', 'Apache Cassandra', 'database', ['Cassandra'], { broader: ['nosql'] }],
  [
    'relational_db',
    'Relational databases',
    'database',
    ['relational database', 'RDBMS'],
    {
      related: ['sql'],
    },
  ],
  ['nosql', 'NoSQL', 'database', ['NoSQL databases', 'non-relational databases']],
  // Cloud & infrastructure
  ['cloud', 'Cloud computing', 'cloud', ['cloud platforms', 'cloud infrastructure']],
  ['aws', 'Amazon Web Services', 'cloud', ['AWS'], { broader: ['cloud'], related: ['gcp', 'azure'] }],
  [
    'gcp',
    'Google Cloud Platform',
    'cloud',
    ['GCP', 'Google Cloud'],
    { broader: ['cloud'], related: ['aws', 'azure'] },
  ],
  ['azure', 'Microsoft Azure', 'cloud', ['Azure'], { broader: ['cloud'], related: ['aws', 'gcp'] }],
  ['aws_lambda', 'AWS Lambda', 'cloud', ['Lambda functions'], { broader: ['aws', 'serverless'] }],
  ['s3', 'Amazon S3', 'cloud', ['S3', 'AWS S3'], { broader: ['aws'] }],
  ['ec2', 'Amazon EC2', 'cloud', ['EC2', 'AWS EC2'], { broader: ['aws'] }],
  ['serverless', 'Serverless', 'cloud', ['serverless computing', 'FaaS'], { broader: ['cloud'] }],
  ['iac', 'Infrastructure as code', 'devops', ['IaC', 'infrastructure-as-code']],
  ['terraform', 'Terraform', 'devops', [], { broader: ['iac'] }],
  ['cloudformation', 'AWS CloudFormation', 'devops', ['CloudFormation'], { broader: ['iac', 'aws'] }],
  ['ansible', 'Ansible', 'devops', [], { related: ['iac'] }],
  ['pulumi', 'Pulumi', 'devops', [], { broader: ['iac'] }],
  // DevOps
  [
    'docker',
    'Docker',
    'devops',
    ['Docker Compose', 'Dockerfile', 'Dockerfiles'],
    {
      broader: ['containers'],
      related: ['kubernetes'],
    },
  ],
  [
    'kubernetes',
    'Kubernetes',
    'devops',
    ['k8s', 'kube', 'EKS', 'GKE', 'AKS'],
    {
      broader: ['container_orchestration'],
      related: ['docker', 'helm'],
    },
  ],
  ['helm', 'Helm', 'devops', ['Helm charts'], { related: ['kubernetes'] }],
  [
    'containers',
    'Containerization',
    'devops',
    ['containers', 'containerisation', 'containerized'],
    {
      related: ['container_orchestration'],
    },
  ],
  ['container_orchestration', 'Container orchestration', 'devops', [], { related: ['containers'] }],
  [
    'cicd',
    'CI/CD',
    'devops',
    [
      'CICD',
      'continuous integration',
      'continuous delivery',
      'continuous deployment',
      'continuous integration and delivery',
    ],
  ],
  ['github_actions', 'GitHub Actions', 'devops', [], { broader: ['cicd'], related: ['github'] }],
  ['gitlab_ci', 'GitLab CI', 'devops', ['GitLab CI/CD'], { broader: ['cicd'] }],
  ['jenkins', 'Jenkins', 'devops', [], { broader: ['cicd'] }],
  ['git', 'Git', 'devops', [], { related: ['github'] }],
  ['github', 'GitHub', 'devops', [], { related: ['git'] }],
  ['linux', 'Linux', 'devops', []],
  ['devops', 'DevOps', 'devops', ['Dev Ops'], { related: ['cicd', 'sre'] }],
  [
    'sre',
    'Site reliability engineering',
    'devops',
    ['SRE', 'site reliability'],
    { related: ['observability'] },
  ],
  ['observability', 'Observability', 'devops', []],
  ['prometheus', 'Prometheus', 'devops', [], { broader: ['observability'] }],
  ['grafana', 'Grafana', 'devops', [], { broader: ['observability'] }],
  ['opentelemetry', 'OpenTelemetry', 'devops', ['OTel'], { broader: ['observability'] }],
  [
    'microservices',
    'Microservices',
    'practice',
    ['microservice', 'micro-services', 'microservice architecture'],
    {
      related: ['distributed_systems'],
    },
  ],
  [
    'event_driven',
    'Event-driven architecture',
    'practice',
    ['event driven', 'EDA', 'message queues'],
    {
      related: ['microservices'],
    },
  ],
  // Engineering practice
  [
    'backend',
    'Backend development',
    'practice',
    ['back-end', 'backend', 'back end development', 'server-side'],
  ],
  ['frontend', 'Frontend development', 'practice', ['front-end', 'frontend', 'front end development']],
  [
    'full_stack',
    'Full-stack development',
    'practice',
    ['full stack', 'fullstack'],
    {
      related: ['backend', 'frontend'],
    },
  ],
  ['mobile_dev', 'Mobile development', 'practice', ['mobile app development', 'mobile apps']],
  ['ios', 'iOS development', 'practice', ['iOS'], { broader: ['mobile_dev'] }],
  ['android', 'Android development', 'practice', ['Android'], { broader: ['mobile_dev'] }],
  ['html', 'HTML', 'framework', ['HTML5'], { broader: ['frontend'] }],
  ['css', 'CSS', 'framework', ['CSS3', 'SCSS', 'Sass'], { broader: ['frontend'] }],
  ['tailwind', 'Tailwind CSS', 'framework', ['Tailwind', 'TailwindCSS'], { broader: ['css'] }],
  ['agile', 'Agile', 'practice', ['agile methodologies', 'agile development']],
  ['scrum', 'Scrum', 'practice', [], { broader: ['agile'] }],
  ['kanban', 'Kanban', 'practice', [], { broader: ['agile'] }],
  ['tdd', 'Test-driven development', 'practice', ['TDD'], { related: ['unit_testing'] }],
  ['unit_testing', 'Unit testing', 'practice', ['unit tests', 'automated testing', 'automated tests']],
  [
    'system_design',
    'System design',
    'practice',
    ['systems design', 'software architecture'],
    {
      related: ['distributed_systems'],
    },
  ],
  ['distributed_systems', 'Distributed systems', 'practice', ['distributed computing']],
  ['api_design', 'API design', 'practice', ['API development']],
  ['oop', 'Object-oriented programming', 'practice', ['OOP', 'object oriented design']],
  ['appsec', 'Application security', 'practice', ['AppSec', 'secure coding', 'OWASP']],
  ['oauth', 'OAuth', 'practice', ['OAuth 2.0', 'OAuth2', 'OpenID Connect', 'OIDC'], { broader: ['appsec'] }],
  ['accessibility', 'Accessibility', 'design', ['a11y', 'WCAG']],
  ['ux_design', 'UX design', 'design', ['user experience design', 'UX'], { related: ['ui_design'] }],
  ['ui_design', 'UI design', 'design', ['user interface design', 'UI'], { related: ['ux_design'] }],
  ['figma', 'Figma', 'design', [], { related: ['ui_design'] }],
  ['jira', 'Jira', 'business', ['Atlassian Jira'], { related: ['agile'] }],
  ['product_management', 'Product management', 'business', ['product manager', 'product ownership']],
  ['project_management', 'Project management', 'business', ['project manager', 'program management']],
  ['stakeholder_management', 'Stakeholder management', 'business', ['stakeholder engagement']],
  ['crm', 'Customer relationship management', 'business', ['CRM', 'CRM systems']],
  ['salesforce', 'Salesforce', 'business', ['SFDC'], { broader: ['crm'] }],
  ['seo', 'Search engine optimization', 'business', ['SEO', 'search engine optimisation']],
  ['digital_marketing', 'Digital marketing', 'business', ['online marketing'], { related: ['seo'] }],
  // HR & people
  [
    'recruiting',
    'Recruitment',
    'hr',
    ['recruiting', 'talent acquisition', 'full-cycle recruiting', 'full cycle recruiting'],
  ],
  ['sourcing', 'Candidate sourcing', 'hr', ['talent sourcing'], { broader: ['recruiting'] }],
  [
    'technical_recruiting',
    'Technical recruiting',
    'hr',
    ['tech recruiting', 'technical recruitment'],
    {
      broader: ['recruiting'],
    },
  ],
  [
    'interviewing',
    'Structured interviewing',
    'hr',
    ['competency-based interviewing', 'behavioral interviewing'],
    {
      related: ['recruiting'],
    },
  ],
  ['onboarding', 'Employee onboarding', 'hr', ['onboarding', 'new hire onboarding']],
  ['hris', 'HRIS', 'hr', ['human resources information system', 'HR information systems', 'HCM systems']],
  [
    'ats',
    'Applicant tracking systems',
    'hr',
    ['ATS', 'applicant tracking system'],
    { related: ['recruiting'] },
  ],
  ['workday', 'Workday', 'hr', ['Workday HCM'], { broader: ['hris'] }],
  ['successfactors', 'SAP SuccessFactors', 'hr', ['SuccessFactors'], { broader: ['hris'] }],
  ['greenhouse', 'Greenhouse', 'hr', [], { broader: ['ats'] }],
  ['payroll', 'Payroll', 'hr', ['payroll administration', 'payroll processing']],
  [
    'comp_ben',
    'Compensation and benefits',
    'hr',
    ['comp and ben', 'C&B', 'total rewards', 'compensation & benefits'],
  ],
  ['employee_relations', 'Employee relations', 'hr', ['labor relations', 'labour relations']],
  [
    'performance_management',
    'Performance management',
    'hr',
    ['performance reviews', 'performance appraisal'],
  ],
  [
    'l_and_d',
    'Learning and development',
    'hr',
    ['L&D', 'training and development', 'learning & development'],
  ],
  ['dei', 'Diversity, equity and inclusion', 'hr', ['DEI', 'D&I', 'DE&I', 'diversity and inclusion', 'ED&I']],
  ['employer_branding', 'Employer branding', 'hr', ['employer brand']],
  ['workforce_planning', 'Workforce planning', 'hr', ['headcount planning', 'strategic workforce planning']],
  ['hrbp', 'HR business partner', 'hr', ['HRBP', 'HR business partnering']],
  ['employment_law', 'Employment law', 'hr', ['labor law', 'labour law', 'employment legislation']],
  [
    'people_analytics',
    'People analytics',
    'hr',
    ['HR analytics', 'workforce analytics'],
    {
      related: ['data_analysis'],
    },
  ],
  ['change_management', 'Change management', 'business', ['organizational change']],
  // Soft skills
  [
    'communication',
    'Communication skills',
    'soft_skill',
    ['communication', 'written communication', 'verbal communication'],
  ],
  ['leadership', 'Leadership', 'soft_skill', ['team leadership', 'people leadership', 'people management']],
  ['mentoring', 'Mentoring', 'soft_skill', ['mentorship', 'coaching engineers']],
  ['problem_solving', 'Problem solving', 'soft_skill', ['problem-solving skills', 'analytical thinking']],
  [
    'collaboration',
    'Cross-functional collaboration',
    'soft_skill',
    ['cross functional collaboration', 'teamwork'],
  ],
  // Credentials
  [
    'bachelors',
    "Bachelor's degree",
    'credential',
    ['bachelor degree', 'BSc', 'B.S.', 'B.Sc.', 'undergraduate degree'],
  ],
  ['masters', "Master's degree", 'credential', ['master degree', 'MSc', 'M.S.', 'M.Sc.', 'graduate degree']],
  ['phd', 'PhD', 'credential', ['Ph.D.', 'doctorate', 'doctoral degree']],
  [
    'computer_science',
    'Computer science',
    'credential',
    ['CS degree', 'computer engineering'],
    {
      caseSensitive: [],
    },
  ],
  [
    'aws_certified',
    'AWS Certified Solutions Architect',
    'credential',
    ['AWS Solutions Architect'],
    {
      related: ['aws'],
    },
  ],
  ['pmp', 'Project Management Professional', 'credential', ['PMP'], { related: ['project_management'] }],
  ['cka', 'Certified Kubernetes Administrator', 'credential', ['CKA'], { related: ['kubernetes'] }],
  [
    'shrm',
    'SHRM Certified Professional',
    'credential',
    ['SHRM-CP', 'SHRM-SCP', 'SHRM'],
    { related: ['hrbp'] },
  ],
  ['cipd', 'CIPD', 'credential', ['CIPD qualification', 'Chartered MCIPD']],
  ['cissp', 'CISSP', 'credential', [], { related: ['appsec'] }],
  ['csm', 'Certified ScrumMaster', 'credential', ['CSM', 'Certified Scrum Master'], { related: ['scrum'] }],
];

function build(): readonly TaxonomyTerm[] {
  const related = new Map<string, Set<string>>();
  for (const [id, , , , rel] of RAW) {
    for (const r of rel?.related ?? []) {
      if (!related.has(id)) related.set(id, new Set());
      if (!related.has(r)) related.set(r, new Set());
      related.get(id)!.add(r);
      related.get(r)!.add(id);
    }
  }
  return RAW.map(([id, canonical, category, aliases, rel]) =>
    Object.freeze({
      id,
      canonical,
      category,
      aliases: Object.freeze([...aliases]),
      broader: Object.freeze([...(rel?.broader ?? [])]),
      related: Object.freeze([...(related.get(id) ?? [])]),
      caseSensitive: Object.freeze([...(rel?.caseSensitive ?? [])]),
    }),
  );
}

export const TAXONOMY: readonly TaxonomyTerm[] = Object.freeze(build());

const BY_ID = new Map(TAXONOMY.map((t) => [t.id, t]));
const BY_KEY = new Map<string, TaxonomyTerm>();
for (const t of TAXONOMY) {
  for (const form of [t.canonical, ...t.aliases]) {
    const key = keywordKey(form);
    if (key && !BY_KEY.has(key)) BY_KEY.set(key, t);
  }
}

export function getTerm(id: string): TaxonomyTerm | null {
  return BY_ID.get(id) ?? null;
}

/** Finds a taxonomy term by id, canonical form or alias (with a simple plural fallback). */
export function lookupTerm(phrase: string): TaxonomyTerm | null {
  const byId = BY_ID.get(phrase);
  if (byId) return byId;
  const key = keywordKey(phrase);
  if (!key) return null;
  const direct = BY_KEY.get(key);
  if (direct) return direct;
  if (key.length > 3 && key.endsWith('s')) return BY_KEY.get(key.slice(0, -1)) ?? null;
  return null;
}

export type Canonicalized = {
  canonical: string;
  termId: string | null;
  matchedVia: 'canonical' | 'alias' | 'none';
};

export function canonicalize(phrase: string): Canonicalized {
  const term = lookupTerm(phrase);
  if (!term) return { canonical: phrase.trim().replace(/\s+/g, ' '), termId: null, matchedVia: 'none' };
  const matchedVia =
    keywordKey(phrase) === keywordKey(term.canonical) || phrase === term.id ? 'canonical' : 'alias';
  return { canonical: term.canonical, termId: term.id, matchedVia };
}

/** Transitive parents of a term (excluding itself). */
export function ancestorsOf(id: string): Set<string> {
  const out = new Set<string>();
  const queue = [...(BY_ID.get(id)?.broader ?? [])];
  while (queue.length) {
    const next = queue.shift()!;
    if (out.has(next)) continue;
    out.add(next);
    queue.push(...(BY_ID.get(next)?.broader ?? []));
  }
  return out;
}

export function areEquivalent(a: string, b: string): boolean {
  const ta = lookupTerm(a);
  const tb = lookupTerm(b);
  if (ta && tb) return ta.id === tb.id;
  if (ta || tb) return false;
  return keywordKey(a) === keywordKey(b);
}

export type TermRelation = 'equivalent' | 'narrower' | 'broader' | 'related' | 'none';

/**
 * Describes `b` relative to `a`: `narrower` means b is a more specific child of a (a ∈ ancestors(b));
 * `broader` means b is a parent of a; `related` is an explicit adjacent concept. None of these except
 * `equivalent` is evidence of the other term.
 */
export function relationBetween(a: string, b: string): TermRelation {
  if (areEquivalent(a, b)) return 'equivalent';
  const ta = lookupTerm(a);
  const tb = lookupTerm(b);
  if (!ta || !tb) return 'none';
  if (ancestorsOf(tb.id).has(ta.id)) return 'narrower';
  if (ancestorsOf(ta.id).has(tb.id)) return 'broader';
  if (ta.related.includes(tb.id)) return 'related';
  return 'none';
}
