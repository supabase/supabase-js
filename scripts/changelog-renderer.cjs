const { default: DefaultChangelogRenderer } = require('nx/release/changelog-renderer')

// Match tool identities by email so model renames and human namesakes are handled correctly.
const automatedAuthors = new Set([
  'noreply@anthropic.com',
  'noreply@openai.com',
  'cursoragent@cursor.com',
  '175728472+copilot@users.noreply.github.com',
])

function isContributor(author) {
  const email = author.email?.trim().toLowerCase() ?? ''
  return !automatedAuthors.has(email) && !email.endsWith('[bot]@users.noreply.github.com')
}

module.exports = class ChangelogRenderer extends DefaultChangelogRenderer {
  filterChanges(changes, project) {
    return super.filterChanges(changes, project).map((change) => ({
      ...change,
      authors: change.authors?.filter(isContributor),
    }))
  }
}
