import Link from "next/link"

export default function Missing() {
  return (
    <div className="page narrow">
      <p className="label brass">Yard</p>
      <h1 className="h2" style={{ marginTop: 8 }}>
        That page is not in the yard
      </h1>
      <Link className="btn pri" style={{ marginTop: 16 }} href="/">
        Back to the catalog
      </Link>
    </div>
  )
}
